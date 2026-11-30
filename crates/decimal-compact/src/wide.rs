use core::{arch::wasm32::*, cell::UnsafeCell, cmp::Ordering};

const WIDTH: usize = 10_000;
const INPUT_CAPACITY: usize = WIDTH + 16;
const OUTPUT_CAPACITY: usize = WIDTH + 24;
const EXPONENT_LIMIT: i32 = 10_000;

struct Buffers {
    input: [[u8; INPUT_CAPACITY]; 2],
    aligned: [[u8; WIDTH]; 2],
    digits: [u8; WIDTH + 2],
    output: [u8; OUTPUT_CAPACITY],
}

struct Memory(UnsafeCell<Buffers>);

// The instance uses unshared memory and the exported operation makes no host calls.
unsafe impl Sync for Memory {}

static MEMORY: Memory = Memory(UnsafeCell::new(Buffers {
    input: [[0; INPUT_CAPACITY]; 2],
    aligned: [[0; WIDTH]; 2],
    digits: [0; WIDTH + 2],
    output: [0; OUTPUT_CAPACITY],
}));

#[unsafe(no_mangle)]
pub extern "C" fn wide_add_input() -> *mut u8 {
    unsafe { (&raw mut (*MEMORY.0.get()).input).cast() }
}

#[unsafe(no_mangle)]
pub extern "C" fn wide_add_output() -> *mut u8 {
    unsafe { (&raw mut (*MEMORY.0.get()).output).cast() }
}

#[unsafe(no_mangle)]
pub extern "C" fn wide_add_capacity() -> u32 {
    INPUT_CAPACITY as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn wide_add_output_capacity() -> u32 {
    OUTPUT_CAPACITY as u32
}

struct Literal<'a> {
    whole: &'a [u8],
    fraction: &'a [u8],
    scale: i32,
    negative: bool,
}

impl Literal<'_> {
    fn len(&self) -> usize {
        self.whole.len() + self.fraction.len()
    }

    fn align(&self, output: &mut [u8], scale: i32) {
        let end = output.len() - (scale - self.scale) as usize;
        let start = end - self.len();
        let point = start + self.whole.len();
        output[..start].fill(b'0');
        output[start..point].copy_from_slice(self.whole);
        output[point..end].copy_from_slice(self.fraction);
        output[end..].fill(b'0');
    }
}

#[target_feature(enable = "simd128")]
fn position(bytes: &[u8], first: u8, second: u8) -> Option<usize> {
    let mut chunks = bytes.chunks_exact(16);
    for (index, chunk) in chunks.by_ref().enumerate() {
        let lanes = unsafe { v128_load(chunk.as_ptr().cast()) };
        let mask = u8x16_bitmask(v128_or(
            u8x16_eq(lanes, u8x16_splat(first)),
            u8x16_eq(lanes, u8x16_splat(second)),
        ));
        if mask != 0 {
            return Some(index * 16 + mask.trailing_zeros() as usize);
        }
    }
    chunks
        .remainder()
        .iter()
        .position(|&b| b == first || b == second)
        .map(|index| bytes.len() / 16 * 16 + index)
}

#[target_feature(enable = "simd128")]
fn ascii_digits(bytes: &[u8]) -> bool {
    let mut chunks = bytes.chunks_exact(16);
    for chunk in chunks.by_ref() {
        let lanes = unsafe { v128_load(chunk.as_ptr().cast()) };
        if v128_any_true(u8x16_gt(
            u8x16_sub(lanes, u8x16_splat(b'0')),
            u8x16_splat(9),
        )) {
            return false;
        }
    }
    chunks.remainder().iter().all(u8::is_ascii_digit)
}

fn sign(bytes: &[u8]) -> (bool, &[u8]) {
    match bytes {
        [b'-', rest @ ..] => (true, rest),
        [b'+', rest @ ..] => (false, rest),
        _ => (false, bytes),
    }
}

#[target_feature(enable = "simd128")]
fn literal(bytes: &[u8]) -> Option<Literal<'_>> {
    let (negative, bytes) = sign(bytes);
    let (mantissa, exponent) = if let Some(index) = position(bytes, b'e', b'E') {
        let (negative, digits) = sign(&bytes[index + 1..]);
        let mut exponent = 0;
        if digits.is_empty() {
            return None;
        }
        for &digit in digits {
            if !digit.is_ascii_digit() {
                return None;
            }
            exponent = exponent * 10 + i32::from(digit - b'0');
            if exponent > EXPONENT_LIMIT {
                return None;
            }
        }
        (&bytes[..index], if negative { -exponent } else { exponent })
    } else {
        (bytes, 0)
    };
    let (whole, fraction) = if let Some(point) = position(mantissa, b'.', b'.') {
        (&mantissa[..point], &mantissa[point + 1..])
    } else {
        (mantissa, &mantissa[mantissa.len()..])
    };
    let digits = whole.len() + fraction.len();
    if digits == 0 || digits > WIDTH || !ascii_digits(whole) || !ascii_digits(fraction) {
        return None;
    }
    let first = whole.iter().position(|&digit| digit != b'0').or_else(|| {
        fraction
            .iter()
            .position(|&digit| digit != b'0')
            .map(|index| whole.len() + index)
    });
    if let Some(first) = first {
        let adjusted = exponent + whole.len() as i32 - first as i32 - 1;
        if adjusted.abs() > EXPONENT_LIMIT {
            return None;
        }
        Some(Literal {
            whole,
            fraction,
            scale: fraction.len() as i32 - exponent,
            negative,
        })
    } else {
        Some(Literal {
            whole: b"0",
            fraction: b"",
            scale: 0,
            negative,
        })
    }
}

#[target_feature(enable = "simd128")]
fn reverse(value: v128) -> v128 {
    i8x16_shuffle::<15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0>(value, value)
}

#[target_feature(enable = "simd128")]
fn mask_lanes(mask: u32) -> v128 {
    let bytes = i32x4_splat(mask as i32);
    let selectors = u8x16(1, 2, 4, 8, 16, 32, 64, 128, 1, 2, 4, 8, 16, 32, 64, 128);
    let bits = i8x16_shuffle::<0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1>(bytes, bytes);
    u8x16_ne(v128_and(bits, selectors), u8x16_splat(0))
}

#[target_feature(enable = "simd128")]
fn add_blocks<const SUBTRACT: bool>(left: &[u8], right: &[u8], result: &mut [u8]) -> u8 {
    let zero = u8x16_splat(b'0');
    let nine = u8x16_splat(b'9');
    let one = u8x16_splat(1);
    let ten = u8x16_splat(10);
    let mut carry = 0;
    for ((left, right), output) in left
        .chunks_exact(16)
        .rev()
        .zip(right.chunks_exact(16).rev())
        .zip(result.chunks_exact_mut(16).rev())
    {
        let left = unsafe { v128_load(left.as_ptr().cast()) };
        let right = unsafe { v128_load(right.as_ptr().cast()) };
        let raw = reverse(if SUBTRACT {
            u8x16_add(u8x16_sub(left, right), zero)
        } else {
            u8x16_sub(u8x16_add(left, right), zero)
        });
        let (generated, propagated) = if SUBTRACT {
            (u8x16_lt(raw, zero), u8x16_eq(raw, zero))
        } else {
            (u8x16_gt(raw, nine), u8x16_eq(raw, nine))
        };
        let generated = u32::from(u8x16_bitmask(generated));
        let propagated = u32::from(u8x16_bitmask(propagated));
        // A binary addition with the same generate and propagate bits gives every carry at once.
        let binary = (generated | propagated) + generated + carry;
        let carries = binary ^ propagated;
        carry = binary >> 16;
        let incoming = v128_and(mask_lanes(carries), one);
        let outgoing = v128_and(mask_lanes(carries >> 1), ten);
        let digits = if SUBTRACT {
            u8x16_add(u8x16_sub(raw, incoming), outgoing)
        } else {
            u8x16_sub(u8x16_add(raw, incoming), outgoing)
        };
        unsafe { v128_store(output.as_mut_ptr().cast(), reverse(digits)) };
    }
    carry as u8
}

fn should_increment(discarded: &[u8], last: u8, negative: bool, rounding: u32) -> bool {
    let first = discarded[0];
    let has_tail = discarded[1..].iter().any(|&digit| digit != b'0');
    match rounding {
        0 => first != b'0' || has_tail,
        1 => false,
        2 => !negative && (first != b'0' || has_tail),
        3 => negative && (first != b'0' || has_tail),
        _ => {
            first > b'5'
                || first == b'5'
                    && (has_tail
                        || match rounding {
                            4 => true,
                            6 => last & 1 != 0,
                            7 => !negative,
                            8 => negative,
                            _ => false,
                        })
        }
    }
}

fn render(digits: &[u8], exponent: i32, negative: bool, output: &mut [u8]) -> usize {
    let start = usize::from(negative);
    output[0] = b'-';
    let output = &mut output[start..];
    let point = exponent + 1;
    let decimal_width = if point <= 0 {
        1 + point.unsigned_abs() as usize + digits.len()
    } else {
        digits.len().max(point as usize)
    };
    let length = if exponent < -6 || decimal_width > WIDTH {
        output[0] = digits[0];
        let marker = if digits.len() == 1 {
            1
        } else {
            output[1] = b'.';
            output[2..digits.len() + 1].copy_from_slice(&digits[1..]);
            digits.len() + 1
        };
        output[marker] = b'e';
        output[marker + 1] = if exponent < 0 { b'-' } else { b'+' };
        let mut magnitude = exponent.unsigned_abs();
        let count = magnitude.ilog10() as usize + 1;
        for digit in output[marker + 2..marker + 2 + count].iter_mut().rev() {
            *digit = b'0' + (magnitude % 10) as u8;
            magnitude /= 10;
        }
        marker + 2 + count
    } else if point <= 0 {
        let offset = 2 + point.unsigned_abs() as usize;
        output[..2].copy_from_slice(b"0.");
        output[2..offset].fill(b'0');
        output[offset..offset + digits.len()].copy_from_slice(digits);
        offset + digits.len()
    } else if point as usize >= digits.len() {
        let point = point as usize;
        output[..digits.len()].copy_from_slice(digits);
        output[digits.len()..point].fill(b'0');
        point
    } else {
        let point = point as usize;
        output[..point].copy_from_slice(&digits[..point]);
        output[point] = b'.';
        output[point + 1..digits.len() + 1].copy_from_slice(&digits[point..]);
        digits.len() + 1
    };
    length + start
}

#[unsafe(no_mangle)]
#[target_feature(enable = "simd128")]
pub unsafe extern "C" fn wide_add(
    left_len: usize,
    right_len: usize,
    precision: u32,
    rounding: u32,
) -> usize {
    if left_len > INPUT_CAPACITY
        || right_len > INPUT_CAPACITY
        || !(1..=10_000).contains(&precision)
        || rounding > 8
    {
        return 0;
    }
    let buffers = unsafe { &mut *MEMORY.0.get() };
    let Some(left) = literal(&buffers.input[0][..left_len]) else {
        return 0;
    };
    let Some(right) = literal(&buffers.input[1][..right_len]) else {
        return 0;
    };
    let scale = left.scale.max(right.scale);
    let width = (left.len() + (scale - left.scale) as usize)
        .max(right.len() + (scale - right.scale) as usize)
        .next_multiple_of(16);
    if width > WIDTH {
        return 0;
    }
    let [left_digits, right_digits] = &mut buffers.aligned;
    let left_digits = &mut left_digits[..width];
    let right_digits = &mut right_digits[..width];
    left.align(left_digits, scale);
    right.align(right_digits, scale);
    let digits = &mut buffers.digits[..width + 2];
    let negative;
    digits[0] = b'0';
    if left.negative == right.negative {
        digits[1] = b'0' + add_blocks::<false>(left_digits, right_digits, &mut digits[2..]);
        negative = left.negative;
    } else {
        digits[1] = b'0';
        let order = (*left_digits).cmp(right_digits);
        if order == Ordering::Greater {
            add_blocks::<true>(left_digits, right_digits, &mut digits[2..]);
            negative = left.negative;
        } else if order == Ordering::Less {
            add_blocks::<true>(right_digits, left_digits, &mut digits[2..]);
            negative = right.negative;
        } else {
            return render(b"0", 0, rounding == 3, &mut buffers.output);
        }
    }
    let Some(mut start) = digits.iter().position(|&digit| digit != b'0') else {
        return render(b"0", 0, negative, &mut buffers.output);
    };
    let mut end = digits.len().min(start + precision as usize);
    if end < digits.len() && should_increment(&digits[end..], digits[end - 1], negative, rounding) {
        if let Some(index) = digits[start..end].iter().rposition(|&digit| digit != b'9') {
            let index = start + index;
            digits[index] += 1;
            end = index + 1;
        } else {
            start -= 1;
            digits[start] = b'1';
            end = start + 1;
        }
    }
    while end > start + 1 && digits[end - 1] == b'0' {
        end -= 1;
    }
    let exponent = digits.len() as i32 - scale - start as i32 - 1;
    if exponent.abs() > EXPONENT_LIMIT {
        return 0;
    }
    render(&digits[start..end], exponent, negative, &mut buffers.output)
}
