// Who controls Ming: the same protocol Xyne AI (python-agent, ai/session_manager.py) speaks with the
// dashboard (machines/roomMachine.ts), answering only messages whose `agent` is Ming's identity.
//   from people: ai_voice_toggle {enabled}, ai_control_request, ai_control_transfer {new_controller_*}
//   from Ming:   ai_controller_changed {controller, controllerName}
// Asking for control while someone has it is between the dashboards (they show the controller the
// request); the controller approving it sends ai_control_transfer. Ming hears the controller only.
import { RoomEvent, type RemoteParticipant } from '@livekit/rtc-node';
import { listenTo } from './audio.ts';
import { log } from './config.ts';
import { onJoin, onLeave, room } from './call.ts';

export interface Controller { id: string | null; name: string | null }
export const control: Controller = { id: null, name: null };
let onChange: (now: Controller, previous: string | null) => void = () => {};
export const onControllerChange = (fn: typeof onChange): void => { onChange = fn; };

function announce(to?: string): void {
  const body = JSON.stringify({ type: 'ai_controller_changed', controller: control.id, controllerName: control.name });
  room?.localParticipant?.publishData(new TextEncoder().encode(body), { reliable: true, ...(to && { destination_identities: [to] }) })
    .catch((e: Error) => log('[control] send:', e.message));
}

function setController(id: string | null, name: string | null): void {
  if (id === control.id) return;
  const previous = control.name;
  Object.assign(control, { id, name });
  log('[control]', id ? `talking with ${name}` : 'nobody is talking with Ming');
  listenTo(id);
  announce();
  onChange(control, previous);
}

interface ControlMessage { type?: string; agent?: string; enabled?: boolean; new_controller_id?: string; new_controller_name?: string }

onJoin((r) => {
  r.on(RoomEvent.DataReceived, (payload: Uint8Array, sender?: RemoteParticipant) => {
    if (!sender || sender.identity.startsWith('agent-')) return;
    let m: ControlMessage;
    try { m = JSON.parse(new TextDecoder().decode(payload)); } catch { return; }
    if (m.agent !== r.localParticipant?.identity) return;
    const name = sender.name || sender.identity;
    if (m.type === 'ai_voice_toggle') {
      if (m.enabled && !control.id) setController(sender.identity, name);
      else if (!m.enabled && control.id === sender.identity) setController(null, null);
    } else if (m.type === 'ai_control_request' && !control.id) {
      setController(sender.identity, name);
    } else if (m.type === 'ai_control_transfer' && control.id === sender.identity && m.new_controller_id) {
      setController(m.new_controller_id, m.new_controller_name || m.new_controller_id);
    }
  });
  r.on(RoomEvent.ParticipantDisconnected, (p: RemoteParticipant) => { if (p.identity === control.id) setController(null, null); });
  // Newcomers learn the state; sent after a moment, as people drop data from someone they haven't seen join.
  r.on(RoomEvent.ParticipantConnected, (p: RemoteParticipant) => setTimeout(() => room === r && announce(p.identity), 1500));
  setTimeout(() => room === r && announce(), 1500);
});
onLeave(() => Object.assign(control, { id: null, name: null }));
