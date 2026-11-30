#![cfg_attr(target_arch = "wasm32", no_std)]

use core::sync::atomic::{AtomicU64, Ordering};

mod unary;

#[cfg(any(target_arch = "wasm32", test))]
mod sum;

#[cfg(target_arch = "wasm32")]
mod wide;

const LIMIT: i128 = 100_000_000_000_000;
const TAIL_BASE: u64 = 100_000;
const POWERS_OF_TEN: [u64; 16] = [
    1,
    10,
    100,
    1_000,
    10_000,
    100_000,
    1_000_000,
    10_000_000,
    100_000_000,
    1_000_000_000,
    10_000_000_000,
    100_000_000_000,
    1_000_000_000_000,
    10_000_000_000_000,
    100_000_000_000_000,
    1_000_000_000_000_000,
];
static OUTPUT: [AtomicU64; 3] = [const { AtomicU64::new(0) }; 3];

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

fn unpack(packed: f64) -> (i64, u32) {
    let packed = packed as i64;
    (packed >> 4, (packed & 15) as u32)
}

fn pack(coefficient: i128, scale: u32) -> f64 {
    if coefficient.abs() >= LIMIT || scale > 15 {
        return f64::NAN;
    }
    (coefficient as i64 * 16 + i64::from(scale)) as f64
}

fn add(left: f64, right: f64, subtract: bool) -> f64 {
    let (lhs, left_scale) = unpack(left);
    let (rhs, right_scale) = unpack(right);
    let rhs = if subtract { -rhs } else { rhs };
    if left_scale == right_scale {
        return pack(i128::from(lhs + rhs), left_scale);
    }
    let scale = left_scale.max(right_scale);
    let lhs = i128::from(lhs) * i128::from(POWERS_OF_TEN[(scale - left_scale) as usize]);
    let rhs = i128::from(rhs) * i128::from(POWERS_OF_TEN[(scale - right_scale) as usize]);
    pack(lhs + rhs, scale)
}

#[unsafe(no_mangle)]
pub extern "C" fn compact_plus(left: f64, right: f64) -> f64 {
    add(left, right, false)
}

#[unsafe(no_mangle)]
pub extern "C" fn compact_minus(left: f64, right: f64) -> f64 {
    add(left, right, true)
}

#[unsafe(no_mangle)]
pub extern "C" fn compact_times(left: f64, right: f64) -> f64 {
    let (lhs, left_scale) = unpack(left);
    let (rhs, right_scale) = unpack(right);
    match lhs.checked_mul(rhs) {
        Some(coefficient) => pack(i128::from(coefficient), left_scale + right_scale),
        None => f64::NAN,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn compact_division_output() -> *const AtomicU64 {
    OUTPUT.as_ptr()
}

fn store_result(head: u64, tail: u64, scale: i32, negative: bool) -> bool {
    let sign = if negative { -1.0 } else { 1.0 };
    OUTPUT[0].store((sign * head as f64).to_bits(), Ordering::Relaxed);
    OUTPUT[1].store((tail as f64).to_bits(), Ordering::Relaxed);
    OUTPUT[2].store(f64::from(scale).to_bits(), Ordering::Relaxed);
    true
}

#[unsafe(no_mangle)]
pub extern "C" fn compact_divide(left: f64, right: f64) -> bool {
    let (lhs, left_scale) = unpack(left);
    let (rhs, right_scale) = unpack(right);
    let numerator = lhs.unsigned_abs();
    let denominator = rhs.unsigned_abs();
    if denominator == 0 || numerator < denominator || i128::from(numerator) >= LIMIT {
        return false;
    }

    let integer = numerator / denominator;
    let remainder = numerator - integer * denominator;
    let exponent_shift = left_scale as i32 - right_scale as i32;
    let negative = (lhs < 0) != (rhs < 0);
    if remainder == 0 {
        return store_result(integer, 0, exponent_shift + 5, negative);
    }
    if denominator <= 10_000
        && (denominator % 2 == 0 || denominator % 5 == 0)
        && integer < 10_000_000_000
    {
        let scaled = remainder * 10_000;
        let fractional = scaled / denominator;
        if scaled == fractional * denominator {
            return store_result(
                integer * 10_000 + fractional,
                0,
                exponent_shift + 9,
                negative,
            );
        }
    }
    let places = 14 - integer.ilog10();
    let head_base = POWERS_OF_TEN[places as usize];
    let Some(shifted) = remainder.checked_mul(head_base) else {
        return false;
    };
    let head_part = shifted / denominator;
    let mut head = integer * head_base + head_part;
    let shifted = (shifted - head_part * denominator) * TAIL_BASE;
    let tail_part = shifted / denominator;
    let mut tail = tail_part + u64::from(2 * (shifted - tail_part * denominator) >= denominator);
    let mut scale = exponent_shift + places as i32 + 5;
    if tail == TAIL_BASE {
        head += 1;
        tail = 0;
    }
    if tail == 0 {
        while head % 10 == 0 {
            head /= 10;
            scale -= 1;
        }
    }
    store_result(head, tail, scale, negative)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encoded(coefficient: i64, scale: u32) -> f64 {
        (coefficient * 16 + i64::from(scale)) as f64
    }

    #[test]
    fn exact_operations_align_scales_and_signal_when_a_result_needs_the_full_core() {
        assert_eq!(
            compact_plus(encoded(12, 1), encoded(-35, 2)),
            encoded(85, 2)
        );
        assert_eq!(
            compact_minus(encoded(125, 2), encoded(5, 1)),
            encoded(75, 2)
        );
        assert_eq!(compact_times(encoded(-2, 1), encoded(3, 1)), encoded(-6, 2));
        assert!(compact_plus(encoded(99_999_999_999_999, 0), encoded(1, 0)).is_nan());
        assert!(compact_times(encoded(1, 15), encoded(1, 1)).is_nan());
    }

    #[test]
    fn division_halves_round_up_in_the_five_digit_tail_and_can_carry() {
        let numerator = 12_345_715_803_703.0 * 16.0;
        let divisor = 1_000_003.0 * 16.0;
        assert!(compact_divide(-numerator, divisor));
        assert_eq!(
            std::array::from_fn(|index| f64::from_bits(OUTPUT[index].load(Ordering::Relaxed))),
            [-123_456_787_666_667.0, 0.0, 12.0]
        );
        assert!(!compact_divide(numerator, 0.0));
    }
}
