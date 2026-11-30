use super::pack;
use core::sync::atomic::{AtomicU8, Ordering};

const SUM_CAPACITY: usize = 8192;
static SUM_INPUT: [AtomicU8; SUM_CAPACITY] = [const { AtomicU8::new(0) }; SUM_CAPACITY];

#[unsafe(no_mangle)]
pub extern "C" fn compact_sum_input() -> *const AtomicU8 {
    SUM_INPUT.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn compact_sum_capacity() -> u32 {
    SUM_CAPACITY as u32
}

const LOW_BITS: u64 = 0x0101_0101_0101_0101;
const HIGH_BITS: u64 = 0x8080_8080_8080_8080;
const ASCII_ZEROES: u64 = 0x3030_3030_3030_3030;

fn first_byte(word: u64, byte: u8) -> u32 {
    let difference = word ^ (LOW_BITS * u64::from(byte));
    ((difference.wrapping_sub(LOW_BITS) & !difference & HIGH_BITS).trailing_zeros()) / 8
}

fn parse_word(word: u64, width: u32) -> Option<u32> {
    let shift = (8 - width) * 8;
    let ascii = (word << shift) | (ASCII_ZEROES & !(u64::MAX << shift));
    let upper = ascii.wrapping_add(0x4646_4646_4646_4646);
    let lower = ascii.wrapping_sub(ASCII_ZEROES);
    if (upper | lower) & HIGH_BITS != 0 {
        return None;
    }
    let digits = ascii & 0x0f0f_0f0f_0f0f_0f0f;
    let pairs = (digits.wrapping_mul(10).wrapping_add(digits >> 8)) & 0x00ff_00ff_00ff_00ff;
    let groups = (pairs.wrapping_mul(100).wrapping_add(pairs >> 16)) & 0x0000_ffff_0000_ffff;
    Some(groups.wrapping_mul(10_000).wrapping_add(groups >> 32) as u32)
}

#[cfg(target_arch = "wasm32")]
fn read_word(offset: usize) -> u64 {
    debug_assert!(offset <= SUM_CAPACITY - size_of::<u64>());
    // The buffer is initialized private Wasm memory, read only during the synchronous call.
    u64::from_le(unsafe {
        SUM_INPUT
            .as_ptr()
            .add(offset)
            .cast::<u64>()
            .read_unaligned()
    })
}

#[cfg(not(target_arch = "wasm32"))]
fn read_word(offset: usize) -> u64 {
    u64::from_le_bytes(core::array::from_fn(|index| {
        SUM_INPUT[offset + index].load(Ordering::Relaxed)
    }))
}

#[unsafe(no_mangle)]
pub extern "C" fn compact_sum(length: usize, count: usize) -> f64 {
    if length == 0 || length > SUM_CAPACITY - 16 || count == 0 {
        return f64::NAN;
    }
    SUM_INPUT[length].store(b'\n', Ordering::Relaxed);
    let first_dot = first_byte(read_word(0), b'.');
    if !(1..8).contains(&first_dot) {
        return f64::NAN;
    }
    let scale = first_byte(read_word(first_dot as usize + 1), b'\n');
    if !(1..8).contains(&scale) || first_dot + scale > 8 {
        return f64::NAN;
    }

    let mut cursor = 0;
    let mut total = 0u64;
    let mut dot = first_dot;
    let mut integer_shift = dot * 8;
    let mut integer_mask = u64::MAX >> (64 - integer_shift);
    for _ in 0..count {
        if cursor >= length {
            return f64::NAN;
        }
        let initial = read_word(cursor);
        if (initial >> integer_shift) as u8 != b'.' {
            dot = first_byte(initial, b'.');
            if dot == 0 || dot + scale > 8 {
                return f64::NAN;
            }
            integer_shift = dot * 8;
            integer_mask = u64::MAX >> (64 - integer_shift);
        }
        let fraction_start = cursor + dot as usize + 1;
        let end = fraction_start + scale as usize;
        if end > length || SUM_INPUT[end].load(Ordering::Relaxed) != b'\n' {
            return f64::NAN;
        }
        let digits = (initial & integer_mask) | (read_word(fraction_start) << integer_shift);
        let Some(coefficient) = parse_word(digits, dot + scale) else {
            return f64::NAN;
        };
        total += u64::from(coefficient);
        cursor = end + 1;
    }

    if cursor != length + 1 {
        return f64::NAN;
    }
    pack(i128::from(total), scale)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packed_ascii_words_reject_non_digits_in_every_byte_position() {
        for position in 0..8 {
            for byte in u8::MIN..=u8::MAX {
                let mut sample = *b"12345678";
                sample[position] = byte;
                let parsed = parse_word(u64::from_le_bytes(sample), 8);
                let expected = byte.is_ascii_digit().then(|| {
                    std::str::from_utf8(&sample)
                        .unwrap()
                        .parse::<u32>()
                        .unwrap()
                });
                assert_eq!(parsed, expected, "position {position}, byte {byte}");
            }
        }

        assert_eq!(parse_word(u64::from_le_bytes(*b"9\nxxyyzz"), 1), Some(9));
    }
}
