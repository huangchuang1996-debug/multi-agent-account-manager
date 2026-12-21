// Only speculative work is subject to this budget. Explicit switches, groups
// and split views continue to use the user's configured limit.
use super::*;

#[cfg(target_os = "macos")]
pub(super) fn memory_pressure() -> bool {
  use std::ffi::{c_char, c_int, c_void};
  extern "C" {
    fn sysctlbyname(name: *const c_char, out: *mut c_void, size: *mut usize,
      new: *mut c_void, new_len: usize) -> c_int;
  }
  let mut level = 0u32;
  let mut size = std::mem::size_of_val(&level);
  // SAFETY: fixed NUL-terminated name, writable 4-byte result and length,
  // null new value (read only). An unavailable metric never triggers eviction.
  let rc = unsafe {
    sysctlbyname(b"kern.memorystatus_vm_pressure_level\0".as_ptr().cast(),
      std::ptr::addr_of_mut!(level).cast(), &mut size, std::ptr::null_mut(), 0)
  };
  rc == 0 && size == 4 && level >= 2
}

fn can_speculate(max: usize, total: usize, loading: usize, mac: bool, pressure: bool) -> bool {
  if mac {
    !pressure && total < max.min(3) && loading == 0
  } else {
    total < max && loading < MAX_CONCURRENT_PREWARMS
  }
}

pub(super) fn may_prewarm(state: &InnerState) -> bool {
  if state.active_group_id.is_some() || !state.in_flight_group_members.is_empty() {
    return false;
  }
  #[cfg(target_os = "macos")]
  let pressure = memory_pressure();
  #[cfg(not(target_os = "macos"))]
  let pressure = false;
  can_speculate(SessionManager::effective_max_warm_views(&state.store.settings),
    state.warm_pool.len(), state.warm_pool.values().filter(|e| !e.paint_ready).count(),
    cfg!(target_os = "macos"), pressure)
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn speculative_budget_reserves_foreground_capacity() {
    assert!(!can_speculate(10, 0, 0, true, true));
    assert!(!can_speculate(10, 1, 1, true, false));
    assert!(can_speculate(10, 2, 0, true, false));
    assert!(!can_speculate(10, 3, 0, true, false));
    assert!(!can_speculate(2, 2, 0, true, false));
    assert!(can_speculate(10, 6, 2, false, false));
    assert!(!can_speculate(10, 6, 3, false, false));
  }
}
