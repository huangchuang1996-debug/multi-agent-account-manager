//! Local, bounded timings for a single group member. Nothing here becomes
//! chat history, a prompt, a log line or a sync payload.
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::{AppHandle, Emitter};

type Marks = Vec<(&'static str, u64)>;

#[derive(Clone)]
pub(crate) struct Timer {
  start: Instant,
  marks: Arc<Mutex<Marks>>,
  emit: Arc<dyn Fn(Marks) + Send + Sync>,
}

tokio::task_local! {
  static ACTIVE: Timer;
}

impl Timer {
  pub(crate) fn new(app: &AppHandle, group: &str, message: &str, start: Instant) -> Self {
    let app = app.clone();
    let group = group.to_string();
    let message = message.to_string();
    Self {
      start,
      marks: Default::default(),
      emit: Arc::new(move |marks| {
        let _ = app.emit_to("manager", "group-turn-timing", (&group, &message, marks));
      }),
    }
  }

  pub(crate) fn mark(&self, stage: &'static str) {
    let Ok(mut marks) = self.marks.lock() else { return };
    if marks.len() >= 32 || marks.last().is_some_and(|(s, _)| *s == "end" || *s == stage) { return; }
    let elapsed = self.start.elapsed().as_millis() as u64;
    let previous = marks.last().map_or(0, |(_, t)| *t);
    marks.push((stage, elapsed));
    // All marks travel in the next snapshot. Avoid rebuilding the DOM for
    // intermediate metadata within a frame. Never delay first text or end.
    if !emit_now(stage, elapsed.saturating_sub(previous)) { return; }
    let snapshot = marks.clone();
    drop(marks);
    (self.emit)(snapshot);
  }

  pub(crate) async fn measure<F: std::future::Future>(&self, work: F) -> F::Output {
    self.mark("context");
    let result = ACTIVE.scope(self.clone(), work).await;
    self.mark("end");
    result
  }
}

fn emit_now(stage: &str, previous_ms: u64) -> bool {
  match stage {
    "member" | "scope" => false, // preflight is shown only after the post-lock cancellation check
    "attachments" | "profile" | "lookup" | "ready" | "prepare" | "submit" | "settle" => previous_ms >= 16,
    _ => true,
  }
}

pub(crate) fn mark(phase: &'static str) {
  let _ = ACTIVE.try_with(|t| t.mark(phase));
}

pub(crate) fn current() -> Option<Timer> {
  ACTIVE.try_with(Clone::clone).ok()
}

#[cfg(test)]
mod tests {
  use super::*;

  fn test_timer() -> Timer {
    Timer { start: Instant::now(), marks: Default::default(), emit: Arc::new(|_| {}) }
  }

  #[tokio::test]
  async fn each_member_has_its_own_timing_and_finishes_independently() {
    let a = test_timer();
    let b = test_timer();
    let (done, gate) = tokio::sync::oneshot::channel();
    let slow = a.measure(async {
      mark("connecting");
      gate.await.unwrap();
      mark("first");
    });
    let fast = async {
      b.measure(async { mark("ready"); tokio::task::yield_now().await; mark("first"); }).await;
      assert!(current().is_none());
      assert_eq!(b.marks.lock().unwrap().last().unwrap().0, "end");
      done.send(()).unwrap();
    };
    tokio::join!(slow, fast);
    a.mark("late");
    let names = |t: &Timer| t.marks.lock().unwrap().iter().map(|m| m.0).collect::<Vec<_>>();
    assert_eq!(names(&a), ["context","connecting","first","end"]);
    assert_eq!(names(&b), ["context","ready","first","end"]);
  }
}


#[cfg(test)]
mod batching {
  use super::*;

  #[test]
  fn preflight_and_short_metadata_are_batched_but_retained() {
    assert!(!emit_now("lookup", 15));
    assert!(emit_now("lookup", 16));
    for phase in ["context", "thread", "response", "first", "end"] {
      assert!(emit_now(phase, 0));
    }
    let frames = Arc::new(Mutex::new(Vec::new()));
    let target = Arc::clone(&frames);
    let timer = Timer {
      start: Instant::now(), marks: Default::default(),
      emit: Arc::new(move |snapshot| target.lock().unwrap().push(snapshot)),
    };
    for stage in ["member", "scope", "context", "response", "first", "end"] { timer.mark(stage); }
    let sent = frames.lock().unwrap();
    assert_eq!(sent.len(), 4);
    let names = sent.last().unwrap().iter().map(|m| m.0).collect::<Vec<_>>();
    assert_eq!(names, ["member", "scope", "context", "response", "first", "end"]);
  }
}
