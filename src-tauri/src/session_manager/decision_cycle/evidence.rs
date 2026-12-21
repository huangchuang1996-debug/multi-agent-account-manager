//! A consistent claim is still a claim. Only the original operator can
//! attest to the source. This validator never contacts a platform.
use super::*;

pub(super) fn validate(c: &Cycle, block: &str, now: u64) -> Option<()> {
  if c.due_ms == 0 || now < c.due_ms {
    return None;
  }
  for key in ["基线", "对象编号", "范围", "口径"] {
    let actual = field(block, key)?;
    // Older receipts only stored the baseline. Require the new fields on
    // review even when they cannot be compared with a pre-upgrade receipt.
    if (key == "基线" || field(&c.receipt, key).is_some()) && actual != field(&c.receipt, key)? {
      return None;
    }
  }
  let window = field(block, "窗口")?;
  let start = c.due_ms.checked_sub(u64::from(c.plan.hours) * HOUR)?;
  if !same_window(&window, start, c.due_ms) {
    return None;
  }
  let count = field(block, "样本")?.parse::<u64>().ok()?;
  let collected = field(block, "取数时间")?.parse::<u64>().ok()?;
  (count > 0 && (c.due_ms..=now).contains(&collected)).then_some(())
}

// Platform reports may truncate timestamps to minutes. A previous day,
// broader period, missing endpoint or reversed window is not comparable.
fn same_window(value: &str, start: u64, end: u64) -> bool {
  let Some((from, to)) = value.split_once('/') else {
    return false;
  };
  let minute = |v: &str| v.trim().parse::<u64>().ok().map(|t| t / 60_000);
  start < end && minute(from) == Some(start / 60_000) && minute(to) == Some(end / 60_000)
}

#[test]
fn window_rejects_stale_reversed_and_partial_intervals() {
  assert!(same_window("60000/3660000", 60500, 3660500));
  assert!(!same_window("0/3600000", 60500, 3660500));
  assert!(!same_window("3660000/60000", 60500, 3660500));
  assert!(!same_window("60000/", 60500, 3660500));
}

#[test]
fn historical_reviews_without_evidence_are_never_silently_verified() {
  let c: Cycle = serde_json::from_value(serde_json::json!({
    "plan":{"groupId":"g","executor":{"providerId":"muse","uuid":"1"},"reviewer":{"providerId":"muse","uuid":"2"},
      "metric":"核销率","baseline":"5%","hours":24},
    "actor":"local-operator","executorLabel":"运营","reviewerLabel":"主审","phase":"reviewed",
    "executionId":"e","reviewId":"r","receipt":"历史原文","review":"实测：4%","problem":"","nextId":"",
    "dueMs":0,"updatedMs":0,"grantMs":0,"automatic":false
  })).unwrap();
  assert_eq!(c.evidence, Evidence::Reported);
  assert!(c.events.is_empty());
  assert_eq!(c.receipt, "历史原文");
  assert_eq!(c.phase, Phase::Reviewed);
}
