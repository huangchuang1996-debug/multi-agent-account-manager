use super::*;

fn board() -> Value {
  json!({
    "entries":[{
      "key":"S1|抖音来客|collection",
      "generation":3,
      "state":"active",
      "at":123456789,
      "executor":"02",
      "submissionUnknown":false
    }],
    "receipts":[{
      "receiptId":"receipt-1",
      "orderId":"OPS-20261221-001",
      "key":"S1|抖音来客|collection",
      "generation":3,
      "at":123456790
    }]
  })
}

fn accepts(value: Value) -> bool {
  serde_json::from_value::<StatusBoard>(value)
    .map(|board| board.validate().is_ok())
    .unwrap_or(false)
}

#[test]
fn ops_status_wire_format_accepts_desensitized_facts() {
  assert!(accepts(board()));
}

#[test]
fn ops_status_wire_format_refuses_sensitive_extra_fields() {
  let mut value = board();
  value["entries"][0]["token"] = json!("secret");
  assert!(!accepts(value));
  let mut value = board();
  value["entries"][0]["customer"] = json!({"name":"张三"});
  assert!(!accepts(value));
  let mut value = board();
  value["trigger"] = json!("collectNow");
  assert!(!accepts(value));
}

#[test]
fn ops_status_wire_format_refuses_duplicate_or_conflicting_slots() {
  let mut value = board();
  let row = value["entries"][0].clone();
  value["entries"] = json!([row.clone(), row]);
  assert!(!accepts(value));

  let mut value = board();
  let mut changed = value["entries"][0].clone();
  changed["state"] = json!("sealed");
  value["entries"] = json!([value["entries"][0].clone(), changed]);
  assert!(!accepts(value));
}

#[test]
fn ops_status_wire_format_refuses_duplicate_receipts_and_bad_keys() {
  let mut value = board();
  let receipt = value["receipts"][0].clone();
  value["receipts"] = json!([receipt.clone(), receipt]);
  assert!(!accepts(value));

  for key in ["", "S1", "S1|抖音来客", "S1||collection", "|抖音来客|collection"] {
    let mut value = board();
    value["entries"][0]["key"] = json!(key);
    assert!(!accepts(value));
  }
}

#[test]
fn ops_status_wire_format_refuses_out_of_range_time_and_generation() {
  let mut value = board();
  value["entries"][0]["generation"] = json!(9_007_199_254_740_992_u64);
  assert!(!accepts(value));
  let mut value = board();
  value["entries"][0]["at"] = json!(9_007_199_254_740_992_u64);
  assert!(!accepts(value));
}
