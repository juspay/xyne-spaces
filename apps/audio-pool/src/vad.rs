//! Silero VAD v5 (the agent's model): speech probability of each 32 ms window at 16 kHz, with
//! the recurrent state and the last 64 samples carried per stream.

use anyhow::Result;
use ort::environment::Environment;
use ort::session::Session;
use ort::value::Tensor;
use std::sync::LazyLock;

pub const WINDOW: usize = 512;
const CONTEXT: usize = 64;

static ENV: LazyLock<ort::Result<Environment>> =
    LazyLock::new(|| ort::init().with_name("audio-pool").build());

pub struct Silero(Session);

#[derive(Clone)]
pub struct State {
    rnn: Vec<f32>,
    context: [f32; CONTEXT],
}

impl Default for State {
    fn default() -> Self {
        Self {
            rnn: vec![0.0; 2 * 128],
            context: [0.0; CONTEXT],
        }
    }
}

impl Silero {
    pub fn load(path: &str) -> Result<Self> {
        let env = ENV
            .as_ref()
            .map_err(|e| anyhow::anyhow!("onnxruntime: {e}"))?;
        // One call's VAD is one thread's work: ONNX Runtime must not fan out per call.
        let session = || -> ort::Result<Session> {
            Session::builder(env)?
                .with_intra_threads(1)?
                .with_inter_threads(1)?
                .commit_from_file(path)
        };
        Ok(Self(session().map_err(|e| {
            anyhow::anyhow!("silero model {path}: {e}")
        })?))
    }

    pub fn probability(&mut self, state: &mut State, window: &[f32; WINDOW]) -> Result<f32> {
        let input = [state.context.as_slice(), window].concat();
        let outputs = self
            .0
            .run(ort::inputs![
                "input" => Tensor::from_array(([1usize, CONTEXT + WINDOW], input))?,
                "state" => Tensor::from_array(([2usize, 1, 128], state.rnn.clone()))?,
                "sr" => Tensor::from_array(((), vec![16_000i64]))?,
            ])
            .map_err(|e| anyhow::anyhow!("silero: {e}"))?;
        state.rnn = outputs["stateN"].try_extract_tensor::<f32>()?.1.to_vec();
        state.context.copy_from_slice(&window[WINDOW - CONTEXT..]);
        Ok(outputs["output"].try_extract_tensor::<f32>()?.1[0])
    }
}
