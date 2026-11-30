use super::{LIMIT, POWERS_OF_TEN, TAIL_BASE, store_result, unpack};

#[derive(Clone, Copy)]
struct DoubleDouble {
    high: f64,
    low: f64,
}

impl DoubleDouble {
    #[inline(always)]
    const fn new(high: f64, low: f64) -> Self {
        Self { high, low }
    }

    #[inline(always)]
    fn normalized(high: f64, low: f64) -> Self {
        let sum = high + low;
        Self::new(sum, low - (sum - high))
    }

    #[inline(always)]
    fn sum(self, other: Self) -> Self {
        let high = self.high + other.high;
        let shift = high - self.high;
        let low = (self.high - (high - shift)) + (other.high - shift) + self.low + other.low;
        Self::normalized(high, low)
    }

    #[inline(always)]
    fn product(self, other: Self) -> Self {
        let product = exact_product(self.high, other.high);
        Self::normalized(
            product.high,
            product.low + (self.high * other.low + self.low * other.high),
        )
    }

    #[inline(always)]
    fn scaled(self, factor: f64) -> Self {
        let product = exact_product(self.high, factor);
        Self::normalized(product.high, product.low + self.low * factor)
    }

    #[inline(always)]
    fn from_decimal(coefficient: u64, scale: u32) -> Self {
        Self::new(coefficient as f64, 0.0).divided(pow10(scale as usize))
    }

    #[inline(always)]
    fn divided(self, denominator: f64) -> Self {
        let high = self.high / denominator;
        let product = exact_product(high, denominator);
        let low = ((self.high - product.high) + (self.low - product.low)) / denominator;
        Self::new(high, low)
    }
}

#[inline(always)]
fn split(value: f64) -> (f64, f64) {
    let product = 134_217_729.0 * value;
    let high = product - (product - value);
    (high, value - high)
}

#[inline(always)]
fn exact_product(left: f64, right: f64) -> DoubleDouble {
    let high = left * right;
    let (left_hi, left_lo) = split(left);
    let (right_hi, right_lo) = split(right);
    let low = ((left_hi * right_hi - high) + left_hi * right_lo + left_lo * right_hi)
        + left_lo * right_lo;
    DoubleDouble::new(high, low)
}

const SINE_COEFFICIENTS: [DoubleDouble; 12] = [
    DoubleDouble::new(-0.16666666666666666, -9.25185853854297e-18),
    DoubleDouble::new(0.008333333333333333, 1.1564823173178714e-19),
    DoubleDouble::new(-0.0001984126984126984, -1.7209558293420705e-22),
    DoubleDouble::new(2.7557319223985893e-06, -1.858393274046472e-22),
    DoubleDouble::new(-2.505210838544172e-08, 1.448814070935912e-24),
    DoubleDouble::new(1.6059043836821613e-10, 1.2585294588752098e-26),
    DoubleDouble::new(-7.647163731819816e-13, -7.03872877733453e-30),
    DoubleDouble::new(2.8114572543455206e-15, 1.6508842730861433e-31),
    DoubleDouble::new(-8.22063524662433e-18, -2.2141894119604265e-34),
    DoubleDouble::new(1.9572941063391263e-20, -1.3643503830087908e-36),
    DoubleDouble::new(-3.868170170630684e-23, 8.843177655482344e-40),
    DoubleDouble::new(6.446950284384474e-26, -1.9330404233703465e-42),
];

const COSINE_COEFFICIENTS: [DoubleDouble; 12] = [
    DoubleDouble::new(-0.5, 0.0),
    DoubleDouble::new(0.041666666666666664, 2.3129646346357427e-18),
    DoubleDouble::new(-0.001388888888888889, 5.300543954373577e-20),
    DoubleDouble::new(2.48015873015873e-05, 2.1511947866775882e-23),
    DoubleDouble::new(-2.755731922398589e-07, -2.3767714622250297e-23),
    DoubleDouble::new(2.08767569878681e-09, -1.20734505911326e-25),
    DoubleDouble::new(-1.1470745597729725e-11, -2.0655512752830745e-28),
    DoubleDouble::new(4.779477332387385e-14, 4.399205485834081e-31),
    DoubleDouble::new(-1.5619206968586225e-16, -1.1910679660273754e-32),
    DoubleDouble::new(4.110317623312165e-19, 1.4412973378659527e-36),
    DoubleDouble::new(-8.896791392450574e-22, 7.911402614872376e-38),
    DoubleDouble::new(1.6117375710961184e-24, -3.6846573564509766e-41),
];

const HALF_PI: DoubleDouble = DoubleDouble::new(1.5707963267948966, 6.123233995736766e-17);

#[inline(always)]
fn pow10(exponent: usize) -> f64 {
    POWERS_OF_TEN[exponent] as f64
}

fn rounded_output(value: DoubleDouble, negative: bool) -> bool {
    round_with_margin(value, negative, 0.000_01)
}

#[inline]
fn round_with_margin(value: DoubleDouble, negative: bool, margin: f64) -> bool {
    if value.high == 0.0 {
        return store_result(0, 0, 5, negative);
    }
    let mut head_scale = 14usize;
    let mut magnitude = value.high;
    while magnitude < 1.0 {
        magnitude *= 10.0;
        head_scale += 1;
    }
    while magnitude >= 10.0 {
        magnitude *= 0.1;
        head_scale -= 1;
    }
    let scaled = if head_scale <= 15 {
        value.scaled(pow10(head_scale))
    } else {
        value.scaled(pow10(15)).scaled(pow10(head_scale - 15))
    };
    let mut head = scaled.high as u64;
    let mut fraction = (scaled.high - head as f64) + scaled.low;
    if fraction < 0.0 {
        head -= 1;
        fraction += 1.0;
    } else if fraction >= 1.0 {
        head += 1;
        fraction -= 1.0;
    }
    if !(100_000_000_000_000..1_000_000_000_000_000).contains(&head) {
        return false;
    }
    let shifted = fraction * TAIL_BASE as f64 + 0.5;
    let mut tail = shifted as u64;
    let error_margin = shifted - tail as f64;
    if !(margin..1.0 - margin).contains(&error_margin) {
        return false;
    }
    if tail == TAIL_BASE {
        head += 1;
        tail = 0;
    }
    store_result(head, tail, head_scale as i32 + 5, negative)
}

#[cfg(target_arch = "wasm32")]
#[target_feature(enable = "simd128")]
fn estimate_sqrt(value: f64) -> f64 {
    use core::arch::wasm32::{f64x2_extract_lane, f64x2_splat, f64x2_sqrt};
    f64x2_extract_lane::<0>(f64x2_sqrt(f64x2_splat(value)))
}

#[cfg(not(target_arch = "wasm32"))]
fn estimate_sqrt(value: f64) -> f64 {
    value.sqrt()
}

#[unsafe(no_mangle)]
pub extern "C" fn compact_sqrt(packed: f64) -> bool {
    let (coefficient, scale) = unpack(packed);
    if coefficient < 0 || i128::from(coefficient) >= LIMIT {
        return false;
    }
    if coefficient == 0 {
        return store_result(0, 0, 5, false);
    }
    let value = DoubleDouble::from_decimal(coefficient as u64, scale);
    solve_sqrt(value)
}

#[inline(always)]
fn solve_sqrt(value: DoubleDouble) -> bool {
    let high = estimate_sqrt(value.high);
    let square = exact_product(high, high);
    let residual = (value.high - square.high) + (value.low - square.low);
    let correction = residual / (2.0 * high);
    rounded_output(DoubleDouble::normalized(high, correction), false)
}

#[unsafe(no_mangle)]
pub extern "C" fn compact_sin(packed: f64) -> bool {
    let (coefficient, scale) = unpack(packed);
    let absolute = coefficient.unsigned_abs();
    if i128::from(absolute) >= LIMIT || absolute > 4096 * POWERS_OF_TEN[scale as usize] {
        return false;
    }
    sine(DoubleDouble::from_decimal(absolute, scale), coefficient < 0)
}

fn sine(value: DoubleDouble, negative: bool) -> bool {
    if value.high <= 1.0 {
        return rounded_output(solve_sin(value), negative);
    }
    if value.high > 4096.0 {
        return false;
    }
    let quadrant = (value.high * core::f64::consts::FRAC_2_PI + 0.5) as u32;
    let residual = value.sum(HALF_PI.scaled(-f64::from(quadrant)));
    let cosine = quadrant & 1 != 0;
    let negative = negative ^ (quadrant & 2 != 0) ^ (!cosine && residual.high < 0.0);
    let magnitude = if cosine {
        let square = residual.product(residual);
        DoubleDouble::new(1.0, 0.0).sum(square.product(polynomial(square, &COSINE_COEFFICIENTS)))
    } else {
        solve_sin(if residual.high < 0.0 {
            DoubleDouble::new(-residual.high, -residual.low)
        } else {
            residual
        })
    };
    magnitude.high >= 0.01 && round_with_margin(magnitude, negative, 0.000_02)
}

#[inline(always)]
fn solve_sin(value: DoubleDouble) -> DoubleDouble {
    let square = value.product(value);
    let correction = value
        .product(square)
        .product(polynomial(square, &SINE_COEFFICIENTS));
    value.sum(correction)
}

#[inline(always)]
fn polynomial(square: DoubleDouble, coefficients: &[DoubleDouble; 12]) -> DoubleDouble {
    let mut tail = coefficients[11].high;
    for coefficient in coefficients[6..11].iter().rev() {
        tail = tail * square.high + coefficient.high;
    }
    let mut result = DoubleDouble::new(tail, 0.0);
    for coefficient in coefficients[..6].iter().rev() {
        result = result.product(square).sum(*coefficient);
    }
    result
}

#[inline(always)]
fn wide_decimal(head: u64, tail: u64, exponent: i32) -> Option<DoubleDouble> {
    if !(100_000_000_000_000..1_000_000_000_000_000).contains(&head)
        || tail >= POWERS_OF_TEN[15]
        || !(-6..=20).contains(&exponent)
    {
        return None;
    }
    let scale = (14 - exponent).clamp(0, 15);
    let denominator = pow10(scale as usize);
    let leading = DoubleDouble::new(head as f64, 0.0).divided(denominator);
    let fraction = tail as f64 / pow10(15) / denominator;
    let value = leading.sum(DoubleDouble::new(fraction, 0.0));
    Some(match exponent + scale - 14 {
        shift @ ..0 => value.divided(pow10(-shift as usize)),
        0 => value,
        shift => value.scaled(pow10(shift as usize)),
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn wide_sqrt(head: f64, tail: f64, exponent: i32) -> bool {
    wide_decimal(head as u64, tail as u64, exponent).is_some_and(solve_sqrt)
}

#[unsafe(no_mangle)]
pub extern "C" fn wide_sin(head: f64, tail: f64, exponent: i32) -> bool {
    wide_decimal(head.abs() as u64, tail as u64, exponent)
        .is_some_and(|value| sine(value, head < 0.0))
}
