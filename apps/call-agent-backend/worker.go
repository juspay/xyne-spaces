package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
	"github.com/livekit/protocol/livekit"
	"google.golang.org/protobuf/proto"
)

// runCall works on the job's call until it is over, the server ends the job (`ended`) or the worker
// shuts down (`shutdown`). It is what one agent does; everything else here is the same for any.
type runCall func(shutdown context.Context, url, token string, job *livekit.Job, ended <-chan struct{}) error

// worker is a LiveKit agent worker (the protocol livekit-agents speaks): LiveKit offers it the
// jobs the backend dispatches to its agent name, so the backend's dispatch, claim checks and
// redispatch work for it as for the Python agent. Each accepted job is one call.
type worker struct {
	cfg        config
	runCall    runCall
	registered atomic.Bool
	mu         sync.Mutex
	conn       *websocket.Conn
	calls      map[string]func() // by job id: ends the call
	recordings int               // recordings on the backend's socket, which count as calls
	stopping   bool              // run is waiting for the calls: no more recordings
	running    sync.WaitGroup
}

// run works until ctx ends, then waits for its calls to store what they have in hand.
func (w *worker) run(ctx context.Context) {
	defer func() {
		w.mu.Lock()
		w.stopping = true
		w.mu.Unlock()
		w.running.Wait()
	}()
	for backoff := time.Second; ctx.Err() == nil; backoff = min(backoff*2, 30*time.Second) {
		if err := w.session(ctx); err != nil {
			slog.Warn("worker_disconnected", "error", err, "retry_in", backoff)
		}
		select {
		case <-ctx.Done():
		case <-time.After(backoff):
		}
	}
}

// backendClient sends the worker's own requests to the backend. A redirect is never followed: it
// would carry the API key to wherever it points.
var backendClient = &http.Client{
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

// token asks the backend for a LiveKit token that lets this worker register, and nothing else: this
// service holds no LiveKit key. It lasts minutes, so each connection gets its own.
func (w *worker) token(ctx context.Context) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, w.cfg.backendURL+"/internal/transcription-agent/worker-token", nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("x-api-key", w.cfg.backendKey)
	resp, err := backendClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("worker token: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("worker token: the backend answered %d", resp.StatusCode)
	}
	var answer struct{ Token string }
	if err := json.NewDecoder(resp.Body).Decode(&answer); err != nil {
		return "", fmt.Errorf("worker token: %w", err)
	}
	if answer.Token == "" {
		return "", errors.New("worker token: the backend sent none")
	}
	return answer.Token, nil
}

// session registers once and serves the server's messages until the connection drops.
func (w *worker) session(ctx context.Context) error {
	token, err := w.token(ctx)
	if err != nil {
		return err
	}
	url := strings.Replace(strings.TrimRight(w.cfg.livekitURL, "/"), "http", "ws", 1) + "/agent"
	conn, _, err := websocket.DefaultDialer.DialContext(ctx, url, http.Header{"Authorization": {"Bearer " + token}})
	if err != nil {
		return err
	}
	defer conn.Close()
	defer w.registered.Store(false)
	w.mu.Lock()
	w.conn = conn
	w.mu.Unlock()
	go func() { <-ctx.Done(); conn.Close() }()

	err = w.send(&livekit.WorkerMessage{Message: &livekit.WorkerMessage_Register{Register: &livekit.RegisterWorkerRequest{
		Type:      livekit.JobType_JT_ROOM,
		AgentName: w.cfg.agentName,
		Version:   "call-agent-backend/1",
		// Subscribe and publish data (captions); never publish media.
		AllowedPermissions: &livekit.ParticipantPermission{CanSubscribe: true, CanPublishData: true, Agent: true},
	}}})
	if err != nil {
		return err
	}

	stop := make(chan struct{})
	defer close(stop)
	go func() { // load reports double as the keepalive
		for t := time.NewTicker(5 * time.Second); ; {
			select {
			case <-stop:
				return
			case <-t.C:
				w.reportStatus()
			}
		}
	}()

	for {
		_, data, err := conn.ReadMessage()
		if err != nil {
			return err
		}
		var msg livekit.ServerMessage
		if err := proto.Unmarshal(data, &msg); err != nil {
			return err
		}
		switch m := msg.Message.(type) {
		case *livekit.ServerMessage_Register:
			w.registered.Store(true)
			slog.Info("worker_registered", "worker_id", m.Register.WorkerId, "agent_name", w.cfg.agentName)
			w.reportStatus()
		case *livekit.ServerMessage_Availability:
			job := m.Availability.Job
			available := w.active() < w.cfg.maxCalls
			slog.Info("job_offered", "job_id", job.Id, "room", job.Room.GetName(), "available", available)
			_ = w.send(&livekit.WorkerMessage{Message: &livekit.WorkerMessage_Availability{Availability: &livekit.AvailabilityResponse{
				JobId: job.Id, Available: available, ParticipantIdentity: "agent-" + job.Id,
			}}})
		case *livekit.ServerMessage_Assignment:
			w.start(ctx, m.Assignment)
		case *livekit.ServerMessage_Termination:
			w.mu.Lock()
			if end := w.calls[m.Termination.JobId]; end != nil {
				end()
			}
			w.mu.Unlock()
		}
	}
}

func (w *worker) start(ctx context.Context, a *livekit.JobAssignment) {
	job := a.Job
	url := w.cfg.livekitURL
	if a.Url != nil && *a.Url != "" {
		url = *a.Url
	}
	ended := make(chan struct{})
	w.mu.Lock()
	w.calls[job.Id] = sync.OnceFunc(func() { close(ended) })
	w.mu.Unlock()
	w.reportStatus()
	w.running.Go(func() {
		status, reason := livekit.JobStatus_JS_SUCCESS, ""
		if err := w.runCall(ctx, url, a.Token, job, ended); err != nil {
			status, reason = livekit.JobStatus_JS_FAILED, err.Error()
			slog.Error("call_failed", "room", job.Room.GetName(), "job_id", job.Id, "error", err)
		}
		w.mu.Lock()
		delete(w.calls, job.Id)
		w.mu.Unlock()
		_ = w.send(&livekit.WorkerMessage{Message: &livekit.WorkerMessage_UpdateJob{UpdateJob: &livekit.UpdateJobStatus{JobId: job.Id, Status: status, Error: reason}}})
		w.reportStatus()
	})
}

func (w *worker) active() int {
	w.mu.Lock()
	defer w.mu.Unlock()
	return len(w.calls) + w.recordings
}

// reserve holds a place for a recording on the backend's socket; ok is false when the pod is full.
// run waits for it, as for a job.
func (w *worker) reserve() (release func(), ok bool) {
	w.mu.Lock()
	if w.stopping || len(w.calls)+w.recordings >= w.cfg.maxCalls {
		w.mu.Unlock()
		return nil, false
	}
	w.recordings++
	w.running.Add(1)
	w.mu.Unlock()
	w.reportStatus()
	return sync.OnceFunc(func() {
		w.mu.Lock()
		w.recordings--
		w.mu.Unlock()
		w.running.Done()
		w.reportStatus()
	}), true
}

func (w *worker) reportStatus() {
	n := w.active()
	status := livekit.WorkerStatus_WS_AVAILABLE
	if n >= w.cfg.maxCalls {
		status = livekit.WorkerStatus_WS_FULL
	}
	_ = w.send(&livekit.WorkerMessage{Message: &livekit.WorkerMessage_UpdateWorker{UpdateWorker: &livekit.UpdateWorkerStatus{
		Status: &status, Load: float32(n) / float32(w.cfg.maxCalls), JobCount: uint32(n),
	}}})
}

func (w *worker) send(msg *livekit.WorkerMessage) error {
	data, err := proto.Marshal(msg)
	if err != nil {
		return err
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.conn == nil {
		return fmt.Errorf("not connected")
	}
	return w.conn.WriteMessage(websocket.BinaryMessage, data)
}
