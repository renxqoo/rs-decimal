mod billing;
mod division;
mod extended;
mod sine;

pub use billing::{ChargeError, calculate_charge_atoms};
pub use extended::{extended, hypot};

use bigdecimal::{BigDecimal, RoundingMode, Signed, ToPrimitive, Zero, num_bigint::BigInt};
use num_integer::Integer;
use std::{cmp::Ordering, fmt, num::NonZeroU64};

const MAX_DIGITS: usize = 10_000;
const MAX_EXPONENT: i64 = 10_000;
const MAX_DECIMAL_PLACES: u32 = 10_000;
const MAX_INPUT_LENGTH: usize = MAX_DIGITS + 16;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DecimalError {
    InvalidInput,
    InvalidPrecision,
    InvalidRounding,
    InvalidDecimalPlaces,
    OutOfRange,
    DivisionByZero,
    EmptySum,
}

impl fmt::Display for DecimalError {
    fn fmt(&self, output: &mut fmt::Formatter<'_>) -> fmt::Result {
        output.write_str(match self {
            Self::InvalidInput => "Expected a finite decimal string",
            Self::InvalidPrecision => "Precision must be between 1 and 10000",
            Self::InvalidRounding => "Rounding must be an integer between 0 and 8",
            Self::InvalidDecimalPlaces => "Decimal places must be between 0 and 10000",
            Self::OutOfRange => "Decimal exceeds the supported digit or exponent range",
            Self::DivisionByZero => "Division by zero",
            Self::EmptySum => "Expected at least one value to sum",
        })
    }
}

impl std::error::Error for DecimalError {}

#[derive(Clone, Copy, Debug)]
pub enum Rounding {
    Up,
    Down,
    Ceil,
    Floor,
    HalfUp,
    HalfDown,
    HalfEven,
    HalfCeil,
    HalfFloor,
}

impl TryFrom<u32> for Rounding {
    type Error = DecimalError;

    fn try_from(value: u32) -> Result<Self, Self::Error> {
        match value {
            0 => Ok(Self::Up),
            1 => Ok(Self::Down),
            2 => Ok(Self::Ceil),
            3 => Ok(Self::Floor),
            4 => Ok(Self::HalfUp),
            5 => Ok(Self::HalfDown),
            6 => Ok(Self::HalfEven),
            7 => Ok(Self::HalfCeil),
            8 => Ok(Self::HalfFloor),
            _ => Err(DecimalError::InvalidRounding),
        }
    }
}

impl Rounding {
    fn for_sign(self, negative: bool) -> RoundingMode {
        match self {
            Self::Up => RoundingMode::Up,
            Self::Down => RoundingMode::Down,
            Self::Ceil => RoundingMode::Ceiling,
            Self::Floor => RoundingMode::Floor,
            Self::HalfUp => RoundingMode::HalfUp,
            Self::HalfDown => RoundingMode::HalfDown,
            Self::HalfEven => RoundingMode::HalfEven,
            Self::HalfCeil if negative => RoundingMode::HalfDown,
            Self::HalfCeil => RoundingMode::HalfUp,
            Self::HalfFloor if negative => RoundingMode::HalfUp,
            Self::HalfFloor => RoundingMode::HalfDown,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Context {
    precision: NonZeroU64,
    rounding: Rounding,
}

impl Context {
    pub fn new(precision: u32, rounding: Rounding) -> Result<Self, DecimalError> {
        let precision = NonZeroU64::new(u64::from(precision))
            .filter(|precision| precision.get() <= MAX_DIGITS as u64)
            .ok_or(DecimalError::InvalidPrecision)?;
        Ok(Self {
            precision,
            rounding,
        })
    }

    fn finish(self, value: BigDecimal) -> Result<Decimal, DecimalError> {
        if value.decimal_digit_count() <= self.precision.get() {
            return Decimal::checked(value);
        }
        let rounded =
            value.with_precision_round(self.precision, self.rounding.for_sign(value.is_negative()));
        Decimal::checked(rounded)
    }
}

#[derive(Clone, Debug)]
pub struct Decimal(BigDecimal, bool);

impl PartialEq for Decimal {
    fn eq(&self, other: &Self) -> bool {
        self.0 == other.0
    }
}

impl Eq for Decimal {}

impl PartialOrd for Decimal {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for Decimal {
    fn cmp(&self, other: &Self) -> Ordering {
        self.0.cmp(&other.0)
    }
}

impl Decimal {
    pub fn parse(input: &str) -> Result<Self, DecimalError> {
        if let Some(value) = parse_short(input) {
            let negative_zero = value.is_zero() && input.starts_with('-');
            return Ok(Self(value, negative_zero));
        }
        validate_input(input)?;
        let value = input.parse().map_err(|_| DecimalError::InvalidInput)?;
        Ok(Self::checked(value)?.with_zero_sign(input.starts_with('-')))
    }

    fn checked(value: BigDecimal) -> Result<Self, DecimalError> {
        let (coefficient, _) = value.as_bigint_and_scale();
        let normalized = if coefficient.to_i64().is_some_and(|number| number % 10 != 0) {
            value
        } else {
            value.normalized()
        };
        if adjusted_exponent(&normalized).abs() > MAX_EXPONENT {
            return Err(DecimalError::OutOfRange);
        }
        Ok(Self(normalized, false))
    }

    pub fn plus(&self, other: &Self, context: Context) -> Result<Self, DecimalError> {
        Ok(context
            .finish(&self.0 + &other.0)?
            .with_zero_sign(zero_sum_sign(
                self.is_negative(),
                other.is_negative(),
                context.rounding,
            )))
    }

    pub fn minus(&self, other: &Self, context: Context) -> Result<Self, DecimalError> {
        Ok(context
            .finish(&self.0 - &other.0)?
            .with_zero_sign(zero_sum_sign(
                self.is_negative(),
                !other.is_negative(),
                context.rounding,
            )))
    }

    pub fn times(&self, other: &Self, context: Context) -> Result<Self, DecimalError> {
        Ok(context
            .finish(&self.0 * &other.0)?
            .with_zero_sign(self.is_negative() != other.is_negative()))
    }

    pub fn div(&self, other: &Self, context: Context) -> Result<Self, DecimalError> {
        if other.0.is_zero() {
            return Err(DecimalError::DivisionByZero);
        }
        if self.0.is_zero() {
            return Ok(Self(
                BigDecimal::zero(),
                self.is_negative() != other.is_negative(),
            ));
        }
        Self::checked(division::divide(&self.0, &other.0, context))
    }

    pub fn modulo(&self, other: &Self, context: Context, mode: u32) -> Result<Self, DecimalError> {
        let mode = if mode == 9 {
            None
        } else {
            Some(Rounding::try_from(mode)?)
        };
        if other.is_zero() {
            return Err(DecimalError::DivisionByZero);
        }
        if self.is_zero() {
            return Ok(self.clone());
        }
        let (dividend, left_scale) = self.0.as_bigint_and_scale();
        let (divisor, right_scale) = other.0.as_bigint_and_scale();
        let scale = left_scale.max(right_scale);
        let ten = BigInt::from(10u32);
        let dividend = dividend.as_ref() * ten.pow((scale - left_scale) as u32);
        let divisor = divisor.as_ref() * ten.pow((scale - right_scale) as u32);
        let (quotient, mut remainder) = dividend.div_rem(&divisor);
        if let Some(mode) = mode.filter(|_| !remainder.is_zero()) {
            let half = (remainder.abs() * 2u32).cmp(&divisor.abs());
            let negative = self.is_negative() != other.is_negative();
            let adjust = match mode {
                Rounding::Up => true,
                Rounding::Down => false,
                Rounding::Ceil => !negative,
                Rounding::Floor => negative,
                Rounding::HalfUp => half != Ordering::Less,
                Rounding::HalfDown => half == Ordering::Greater,
                Rounding::HalfEven => {
                    half == Ordering::Greater || half == Ordering::Equal && quotient.is_odd()
                }
                Rounding::HalfCeil => {
                    half == Ordering::Greater || half == Ordering::Equal && !negative
                }
                Rounding::HalfFloor => {
                    half == Ordering::Greater || half == Ordering::Equal && negative
                }
            };
            if adjust {
                if negative {
                    remainder += divisor;
                } else {
                    remainder -= divisor;
                }
            }
        } else if mode.is_none() && remainder.is_negative() {
            remainder += divisor.abs();
        }
        Ok(context
            .finish(BigDecimal::new(remainder, scale))?
            .with_zero_sign(matches!(context.rounding, Rounding::Floor)))
    }

    pub fn sum<'a>(
        values: impl IntoIterator<Item = &'a Self>,
        context: Context,
    ) -> Result<Self, DecimalError> {
        let mut values = values.into_iter();
        let initial = values.next().ok_or(DecimalError::EmptySum)?.clone();
        let sum = values.fold(initial, |sum, value| {
            let negative = zero_sum_sign(sum.is_negative(), value.is_negative(), context.rounding);
            Self(sum.0 + &value.0, false).with_zero_sign(negative)
        });
        let negative = sum.is_negative();
        Ok(context.finish(sum.0)?.with_zero_sign(negative))
    }

    pub fn compared_to(&self, other: &Self) -> Ordering {
        self.cmp(other)
    }

    pub fn to_decimal_places(&self, places: u32, rounding: Rounding) -> Result<Self, DecimalError> {
        Ok(Self::checked(self.rounded_to_places(places, rounding)?)?
            .with_zero_sign(self.is_negative()))
    }

    pub fn to_significant_digits(&self, context: Context) -> Result<Self, DecimalError> {
        Ok(context
            .finish(self.0.clone())?
            .with_zero_sign(self.is_negative()))
    }

    fn with_zero_sign(mut self, negative: bool) -> Self {
        self.1 = negative && self.is_zero();
        self
    }

    pub fn is_zero(&self) -> bool {
        self.0.is_zero()
    }

    pub fn is_negative(&self) -> bool {
        self.1 || self.0.is_negative()
    }

    fn rounded_to_places(
        &self,
        places: u32,
        rounding: Rounding,
    ) -> Result<BigDecimal, DecimalError> {
        if places > MAX_DECIMAL_PLACES {
            return Err(DecimalError::InvalidDecimalPlaces);
        }
        let places = i64::from(places);
        if self.0.fractional_digit_count() <= places {
            return Ok(self.0.clone());
        }
        Ok(self
            .0
            .with_scale_round(places, rounding.for_sign(self.0.is_negative())))
    }

    pub fn to_fixed(
        &self,
        places: Option<u32>,
        rounding: Rounding,
    ) -> Result<String, DecimalError> {
        let Some(places) = places else {
            return Ok(self.0.to_plain_string());
        };
        let rounded = Self::checked(self.rounded_to_places(places, rounding)?)?;
        let mut output = rounded.0.to_plain_string();
        if rounded.is_zero() && self.is_negative() && !self.is_zero() {
            output.insert(0, '-');
        }
        let existing = output
            .split_once('.')
            .map_or(0, |(_, fraction)| fraction.len());
        if places > 0 && existing == 0 {
            output.push('.');
        }
        output.extend(std::iter::repeat_n('0', places as usize - existing));
        Ok(output)
    }

    pub fn to_decimal_string(&self) -> String {
        self.format_decimal(false)
    }

    pub fn to_wire_string(&self) -> String {
        if self.1 {
            "-0".to_owned()
        } else {
            self.format_decimal(true)
        }
    }

    fn format_decimal(&self, wire: bool) -> String {
        let exponent = adjusted_exponent(&self.0);
        let needs_scientific_wire = wire && self.0.fractional_digit_count() >= MAX_DIGITS as i64;
        if (-6..21).contains(&exponent) && !needs_scientific_wire {
            return self.0.to_plain_string();
        }
        let mut output = self.0.to_scientific_notation();
        if exponent > 0 {
            let marker = output
                .find('e')
                .expect("scientific notation has an exponent");
            output.insert(marker + 1, '+');
        }
        output
    }
}

fn zero_sum_sign(left: bool, right: bool, rounding: Rounding) -> bool {
    if left == right {
        left
    } else {
        matches!(rounding, Rounding::Floor)
    }
}

fn adjusted_exponent(value: &BigDecimal) -> i64 {
    if value.is_zero() {
        return 0;
    }
    value.decimal_digit_count() as i64 - value.fractional_digit_count() - 1
}

fn strip_sign(input: &str) -> &str {
    input.strip_prefix(['+', '-']).unwrap_or(input)
}

fn parse_short(input: &str) -> Option<BigDecimal> {
    if input.len() > 18 {
        return None;
    }
    let mut coefficient = 0i64;
    let mut scale = 0;
    let mut decimal_point = false;
    let mut has_digit = false;
    for byte in strip_sign(input).bytes() {
        match byte {
            b'0'..=b'9' => {
                coefficient = coefficient * 10 + i64::from(byte - b'0');
                scale += i64::from(decimal_point);
                has_digit = true;
            }
            b'.' if !decimal_point => decimal_point = true,
            _ => return None,
        }
    }
    if !has_digit {
        return None;
    }
    if coefficient == 0 {
        return Some(BigDecimal::zero());
    }
    while coefficient % 10 == 0 {
        coefficient /= 10;
        scale -= 1;
    }
    if input.starts_with('-') {
        coefficient = -coefficient;
    }
    Some(BigDecimal::new(coefficient.into(), scale))
}

fn validate_input(input: &str) -> Result<(), DecimalError> {
    if input.len() > MAX_INPUT_LENGTH {
        return Err(DecimalError::OutOfRange);
    }

    let (mantissa, exponent) = input.split_once(['e', 'E']).unwrap_or((input, "0"));
    let mantissa = strip_sign(mantissa);
    let (whole, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    let exponent_digits = strip_sign(exponent);
    let digits = whole.len() + fraction.len();
    if digits == 0
        || !whole.bytes().all(|byte| byte.is_ascii_digit())
        || !fraction.bytes().all(|byte| byte.is_ascii_digit())
        || exponent_digits.is_empty()
        || !exponent_digits.bytes().all(|byte| byte.is_ascii_digit())
    {
        return Err(DecimalError::InvalidInput);
    }
    let exponent: i64 = exponent.parse().map_err(|_| DecimalError::OutOfRange)?;
    if digits > MAX_DIGITS || !(-MAX_EXPONENT..=MAX_EXPONENT).contains(&exponent) {
        return Err(DecimalError::OutOfRange);
    }
    Ok(())
}
