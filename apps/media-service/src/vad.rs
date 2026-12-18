//! Silero VAD (the agent's model): the probability of speech in each 32 ms window at 16 kHz.

use anyhow::{Result, anyhow};
use ort::environment::Environment;
use ort::session::Session;
use ort::value::Tensor;
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::sync::LazyLock;

pub const WINDOW: usize = 512;
/// Samples before the window that the model wants with it.
pub const CONTEXT: usize = 64;
const MEMORY: usize = 2 * 128;

static ENV: LazyLock<ort::Result<Environment>> =
    LazyLock::new(|| ort::init().with_name("media-service").build());

thread_local! {
    static SILERO: RefCell<Option<Silero>> = const { RefCell::new(None) };
}

/// What the model carries from window to window.
#[derive(Clone, Serialize, Deserialize)]
pub struct Memory(Vec<f32>);

impl Default for Memory {
    fn default() -> Self {
        Self(vec![0.0; MEMORY])
    }
}

pub struct Silero(Session);

/// Runs `work` with this thread's model, loaded on its first use.
pub fn with<T>(path: &str, work: impl FnOnce(&mut Silero) -> Result<T>) -> Result<T> {
    SILERO.with_borrow_mut(|silero| {
        if silero.is_none() {
            *silero = Some(Silero::load(path)?);
        }
        work(silero.as_mut().expect("just loaded"))
    })
}

impl Silero {
    pub fn load(path: &str) -> Result<Self> {
        let env = ENV.as_ref().map_err(|e| anyhow!("onnxruntime: {e}"))?;
        // One request is one thread's work: ONNX Runtime must not fan out.
        let session = || -> ort::Result<Session> {
            Session::builder(env)?
                .with_intra_threads(1)?
                .with_inter_threads(1)?
                .commit_from_file(path)
        };
        session()
            .map(Self)
            .map_err(|e| anyhow!("silero model {path}: {e}"))
    }

    /// `window` is CONTEXT samples and the WINDOW after them.
    pub fn probability(&mut self, memory: &mut Memory, window: &[f32]) -> Result<f32> {
        let outputs = self
            .0
            .run(ort::inputs![
                "input" => Tensor::from_array(([1usize, CONTEXT + WINDOW], window.to_vec()))?,
                "state" => Tensor::from_array(([2usize, 1, MEMORY / 2], memory.0.clone()))?,
                "sr" => Tensor::from_array(((), vec![16_000i64]))?,
            ])
            .map_err(|e| anyhow!("silero: {e}"))?;
        memory.0 = outputs["stateN"].try_extract_tensor::<f32>()?.1.to_vec();
        Ok(outputs["output"].try_extract_tensor::<f32>()?.1[0])
    }
}
