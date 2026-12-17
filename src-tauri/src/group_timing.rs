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
    marks.push((stage, self.start.elapsed().as_millis() as u64));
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
