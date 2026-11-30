use super::{
    Context, Decimal, DecimalError, MAX_DIGITS, MAX_EXPONENT, Rounding, adjusted_exponent,
};
use astro_float_num::{BigFloat, Consts, INF_NEG, INF_POS, NAN, Radix, RoundingMode, Sign};
use bigdecimal::{BigDecimal, Signed, ToPrimitive, Zero, num_bigint::BigInt};
use num_integer::Integer;
use std::{cell::RefCell, cmp::Ordering};

const INTERNAL_ROUND: RoundingMode = RoundingMode::ToEven;

thread_local! {
    static CONSTANTS: RefCell<Option<Consts>> = const { RefCell::new(None) };
}

type Result<T> = std::result::Result<T, DecimalError>;

enum Value {
    Finite(Decimal),
    Infinity(bool),
    Nan,
}

impl Value {
    fn parse(input: &str) -> Result<Self> {
        match input {
            "NaN" | "+NaN" | "-NaN" => Ok(Self::Nan),
            "Infinity" | "+Infinity" => Ok(Self::Infinity(false)),
            "-Infinity" => Ok(Self::Infinity(true)),
            _ => Decimal::parse(input).map(Self::Finite),
        }
    }

    fn sign(&self) -> bool {
        match self {
            Self::Finite(value) => value.is_negative(),
            Self::Infinity(negative) => *negative,
            Self::Nan => false,
        }
    }

    fn zero(&self) -> bool {
        matches!(self, Self::Finite(x) if x.is_zero())
    }

    fn wire(&self) -> String {
        match self {
            Self::Finite(value) => value.to_wire_string(),
            Self::Infinity(true) => "-Infinity".into(),
            Self::Infinity(false) => "Infinity".into(),
            Self::Nan => "NaN".into(),
        }
    }

    fn float(&self, bits: usize, cache: &mut Consts) -> BigFloat {
        match self {
            Self::Finite(value) => BigFloat::parse(
                &value.to_wire_string(),
                Radix::Dec,
                bits,
                INTERNAL_ROUND,
                cache,
            ),
            Self::Infinity(true) => INF_NEG,
            Self::Infinity(false) => INF_POS,
            Self::Nan => NAN,
        }
    }

    fn ieee_number(&self) -> f64 {
        match self {
            Self::Finite(value) => value.to_wire_string().parse().unwrap_or(f64::NAN),
            Self::Infinity(true) => f64::NEG_INFINITY,
            Self::Infinity(false) => f64::INFINITY,
            Self::Nan => f64::NAN,
        }
    }
}

pub fn extended(
    method: &str,
    value: &str,
    operand: Option<&str>,
    context: Context,
) -> Result<String> {
    let lhs = Value::parse(value)?;
    let rhs = operand.map(Value::parse).transpose()?;
    let negative = lhs.sign();
    let output = match method {
        "abs" | "neg" => {
            let sign = if method == "abs" { false } else { !negative };
            match lhs {
                Value::Finite(x) => {
                    let magnitude = x.0.abs();
                    Value::Finite(Decimal(
                        if sign { -magnitude } else { magnitude },
                        sign && x.0.is_zero(),
                    ))
                }
                Value::Infinity(_) => Value::Infinity(sign),
                Value::Nan => Value::Nan,
            }
        }
        "ceil" | "floor" | "round" | "trunc" => {
            let rounding = match method {
                "ceil" => Rounding::Ceil,
                "floor" => Rounding::Floor,
                "trunc" => Rounding::Down,
                _ => context.rounding,
            };
            match lhs {
                Value::Finite(value) => Value::Finite(value.to_decimal_places(0, rounding)?),
                _ => lhs,
            }
        }
        "divToInt" => integer_division(lhs, rhs.ok_or(DecimalError::InvalidInput)?, context)?,
        "toNearest" => nearest(
            lhs,
            rhs.ok_or(DecimalError::InvalidInput)?,
            context.rounding,
        )?,
        "pow" => power(
            &lhs,
            rhs.as_ref().ok_or(DecimalError::InvalidInput)?,
            context,
        )?,
        "sqrt" => match lhs {
            Value::Finite(ref value) if value.is_zero() => lhs,
            Value::Finite(ref value) if !negative => Value::Finite(square_root(&value.0, context)?),
            Value::Infinity(false) => lhs,
            _ => Value::Nan,
        },
        "log" => match rhs.as_ref() {
            Some(base) => logarithm(&lhs, base, context)?,
            None => logarithm(&lhs, &Value::Finite(Decimal::parse("10")?), context)?,
        },
        "tanh" => hyperbolic_tangent(lhs, context)?,
        "tan" => tangent(lhs, context)?,
        "asin" | "acos" => inverse_circular(method, lhs, context)?,
        _ => approximate(method, &lhs, rhs.as_ref(), context)?,
    };
    Ok(output.wire())
}

fn integer_division(lhs: Value, rhs: Value, context: Context) -> Result<Value> {
    let negative = lhs.sign() != rhs.sign();
    if matches!(lhs, Value::Nan) || matches!(rhs, Value::Nan) {
        return Ok(Value::Nan);
    }
    match (lhs, rhs) {
        (Value::Infinity(_), Value::Infinity(_)) => Ok(Value::Nan),
        (Value::Infinity(_), _) => Ok(Value::Infinity(negative)),
        (_, Value::Infinity(_)) => Ok(Value::Finite(Decimal(BigDecimal::zero(), negative))),
        (Value::Finite(lhs), Value::Finite(rhs)) if rhs.is_zero() => Ok(if lhs.is_zero() {
            Value::Nan
        } else {
            Value::Infinity(negative)
        }),
        (Value::Finite(lhs), Value::Finite(rhs)) => {
            let quotient = rounded_quotient(&lhs.0, &rhs.0, Rounding::Down);
            Ok(Value::Finite(
                context
                    .finish(BigDecimal::from(quotient))?
                    .with_zero_sign(negative),
            ))
        }
        _ => Ok(Value::Nan),
    }
}

fn nearest(lhs: Value, rhs: Value, rounding: Rounding) -> Result<Value> {
    let negative = lhs.sign();
    match (lhs, rhs) {
        (_, Value::Nan) | (Value::Nan, _) => Ok(Value::Nan),
        (lhs @ Value::Infinity(_), _) => Ok(lhs),
        (_, Value::Infinity(_)) => Ok(Value::Infinity(negative)),
        (Value::Finite(lhs), Value::Finite(rhs)) => {
            let result = if rhs.is_zero() {
                BigDecimal::zero()
            } else {
                BigDecimal::from(rounded_quotient(&lhs.0, &rhs.0, rounding)) * rhs.0
            };
            let multiple = Decimal::checked(result)?.with_zero_sign(negative);
            if multiple.0.decimal_digit_count() > MAX_DIGITS as u64 {
                return Err(DecimalError::OutOfRange);
            }
            Ok(Value::Finite(multiple))
        }
    }
}

fn rounded_quotient(lhs: &BigDecimal, rhs: &BigDecimal, mode: Rounding) -> BigInt {
    let (left, left_scale) = lhs.as_bigint_and_scale();
    let (right, right_scale) = rhs.as_bigint_and_scale();
    let ten = BigInt::from(10u8);
    let scale = left_scale.max(right_scale);
    let left = left.as_ref() * ten.pow((scale - left_scale) as u32);
    let right = right.as_ref() * ten.pow((scale - right_scale) as u32);
    let (mut quotient, remainder) = left.div_rem(&right);
    if !remainder.is_zero() {
        let negative = left.is_negative() != right.is_negative();
        let half = (remainder.abs() * 2u32).cmp(&right.abs());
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
            Rounding::HalfCeil => half == Ordering::Greater || half == Ordering::Equal && !negative,
            Rounding::HalfFloor => half == Ordering::Greater || half == Ordering::Equal && negative,
        };
        if adjust {
            quotient += if negative { -1 } else { 1 };
        }
    }
    quotient
}

pub fn hypot(values: &[String], context: Context) -> Result<String> {
    let mut sum = BigDecimal::zero();
    let mut nan = false;
    for input in values {
        match Value::parse(input)? {
            Value::Infinity(_) => return Ok("Infinity".into()),
            Value::Nan => nan = true,
            Value::Finite(value) => sum += &value.0 * &value.0,
        }
    }
    if nan {
        return Ok("NaN".into());
    }
    square_root(&sum, context).map(|value| value.to_wire_string())
}

fn square_root(value: &BigDecimal, context: Context) -> Result<Decimal> {
    let (coefficient, scale) = value.as_bigint_and_scale();
    let output_scale = context.precision.get() as i64 - 1 - adjusted_exponent(value).div_euclid(2);
    let shift = output_scale * 2 - scale;
    let factor = BigInt::from(10u8).pow(shift.unsigned_abs() as u32);
    let (scaled, discarded) = if shift < 0 {
        coefficient.div_rem(&factor)
    } else {
        (coefficient.as_ref() * &factor, BigInt::zero())
    };
    let root = scaled.sqrt();
    let remainder = scaled - &root * &root;
    let round_up = match context.rounding {
        Rounding::Up | Rounding::Ceil => !remainder.is_zero() || !discarded.is_zero(),
        Rounding::Down | Rounding::Floor => false,
        mode => {
            let half = match remainder.cmp(&root) {
                Ordering::Equal if shift < 0 => (discarded * 4u8).cmp(&factor),
                Ordering::Equal => Ordering::Less,
                order => order,
            };
            half == Ordering::Greater
                || half == Ordering::Equal
                    && match mode {
                        Rounding::HalfUp | Rounding::HalfCeil => true,
                        Rounding::HalfEven => root.is_odd(),
                        _ => false,
                    }
        }
    };
    Decimal::checked(BigDecimal::new(root + u8::from(round_up), output_scale))
}

fn exact_root(value: &BigDecimal, degree: u32) -> Option<BigDecimal> {
    let (mut coefficient, scale) = value.clone().into_bigint_and_scale();
    let degree_i64 = i64::from(degree);
    let padding = (-scale).rem_euclid(degree_i64);
    if padding != 0 {
        coefficient *= BigInt::from(10u8).pow(padding as u32);
    }
    let root = coefficient.nth_root(degree);
    (root.pow(degree) == coefficient).then(|| BigDecimal::new(root, (scale + padding) / degree_i64))
}

fn exact_integer_power(base: &BigDecimal, exponent: u64) -> Option<BigDecimal> {
    if base.decimal_digit_count().saturating_mul(exponent) > MAX_DIGITS as u64 * 2 {
        return None;
    }
    let (coefficient, scale) = base.as_bigint_and_scale();
    Some(BigDecimal::new(
        coefficient.as_ref().pow(exponent as u32),
        scale * exponent as i64,
    ))
}

fn signed_integer_power(
    base: &BigDecimal,
    exponent: i64,
    context: Context,
) -> Result<Option<Value>> {
    let Some(power) = exact_integer_power(base, exponent.unsigned_abs()) else {
        return Ok(None);
    };
    let result = if exponent < 0 {
        super::division::divide(&BigDecimal::from(1), &power, context)
    } else {
        power
    };
    context
        .finish(result)
        .map(|value| Some(Value::Finite(value)))
}

fn power(lhs: &Value, rhs: &Value, context: Context) -> Result<Value> {
    if !matches!((lhs, rhs), (Value::Finite(_), Value::Finite(_))) || lhs.zero() || rhs.zero() {
        let base = lhs.ieee_number();
        let exponent = rhs.ieee_number();
        if exponent == 0.0 {
            return Value::parse("1");
        }
        if base.is_nan() || exponent.is_nan() || base.abs() == 1.0 && exponent.is_infinite() {
            return Ok(Value::Nan);
        }
        let result = base.powf(exponent);
        if result.is_infinite() {
            return Ok(Value::Infinity(result.is_sign_negative()));
        }
        if result == 0.0 {
            return Ok(Value::Finite(Decimal(
                BigDecimal::zero(),
                result.is_sign_negative(),
            )));
        }
        return Ok(Value::Nan);
    }
    if let (Value::Finite(x), Value::Finite(y)) = (lhs, rhs) {
        let magnitude = x.0.abs();
        let integer = y.0.is_integer();
        if x.is_negative() && !x.is_zero() && !integer {
            return Ok(Value::Nan);
        }
        let exponent = if integer { y.0.to_i64() } else { None };
        if magnitude == BigDecimal::from(1) {
            let negative = x.is_negative() && integer && decimal_odd(&y.0);
            return Value::parse(if negative { "-1" } else { "1" });
        }
        let logarithm = log10_estimate(&magnitude).abs();
        let logarithm_magnitude = if logarithm.is_normal() {
            logarithm.log10()
        } else {
            log10_estimate(&(&magnitude - BigDecimal::from(1)).abs())
                - std::f64::consts::LN_10.log10()
        };
        if log10_estimate(&y.0.abs()) + logarithm_magnitude > ((MAX_EXPONENT + 2) as f64).log10() {
            return Err(DecimalError::OutOfRange);
        }
        if let Some(n) = exponent {
            if let Some(result) = signed_integer_power(&x.0, n, context)? {
                return Ok(result);
            }
        } else if !integer {
            let (numerator, scale) = y.0.as_bigint_and_scale();
            if (1..=9).contains(&scale) {
                let denominator = BigInt::from(10u8).pow(scale as u32);
                let gcd = numerator.gcd(&denominator);
                if let (Some(n), Some(d)) = (
                    (numerator.as_ref() / &gcd).to_i64(),
                    (denominator / gcd).to_u32(),
                ) {
                    if d <= 10_000 {
                        if let Some(root) = exact_root(&x.0, d) {
                            if let Some(result) = signed_integer_power(&root, n, context)? {
                                return Ok(result);
                            }
                        }
                    }
                }
            }
        }
    }
    approximate("pow", lhs, Some(rhs), context)
}

fn decimal_odd(value: &BigDecimal) -> bool {
    let (coefficient, scale) = value.as_bigint_and_scale();
    scale == 0 && coefficient.is_odd()
}

fn log10_estimate(value: &BigDecimal) -> f64 {
    let exponent = adjusted_exponent(value);
    if (-1..=0).contains(&exponent) {
        let delta = value - BigDecimal::from(1);
        return delta.to_f64().unwrap_or(0.0).ln_1p() / std::f64::consts::LN_10;
    }
    let (coefficient, _) = value.as_bigint_and_scale();
    let digits = coefficient.magnitude().to_str_radix(10);
    let width = digits.len().min(16);
    let leading = digits[..width]
        .bytes()
        .fold(0u64, |n, digit| n * 10 + u64::from(digit - b'0'));
    (leading as f64).log10() + (exponent + 1 - width as i64) as f64
}

fn logarithm(lhs: &Value, base: &Value, context: Context) -> Result<Value> {
    if let Value::Finite(b) = base {
        if b.is_zero() || b.is_negative() || b.0 == BigDecimal::from(1) {
            return Ok(Value::Nan);
        }
        if let Value::Finite(x) = lhs {
            if x.is_zero() {
                return Ok(Value::Infinity(true));
            }
            if x.is_negative() {
                return Ok(Value::Nan);
            }
            if x.0 == BigDecimal::from(1) {
                return Value::parse("0");
            }
            if let Some((numerator, denominator)) = exact_logarithm_ratio(&x.0, &b.0) {
                let numerator = BigDecimal::from(numerator);
                let denominator = BigDecimal::from(denominator);
                let result = super::division::divide(&numerator, &denominator, context);
                return Ok(Value::Finite(Decimal::checked(result)?));
            }
        } else if matches!(lhs, Value::Infinity(false)) {
            return Ok(Value::Infinity(false));
        } else {
            return Ok(Value::Nan);
        }
    } else {
        return Ok(Value::Nan);
    }
    approximate("log", lhs, Some(base), context)
}

fn exact_logarithm_ratio(value: &BigDecimal, base: &BigDecimal) -> Option<(i64, i64)> {
    let (value_coefficient, value_scale) = value.as_bigint_and_scale();
    let (base_coefficient, base_scale) = base.as_bigint_and_scale();
    if value_coefficient.as_ref() == &BigInt::from(1)
        && base_coefficient.as_ref() == &BigInt::from(1)
    {
        return Some((value_scale, base_scale));
    }
    let estimate = log10_estimate(value) / log10_estimate(base);
    for denominator in 1..=64 {
        let scaled_estimate = estimate * denominator as f64;
        let numerator = scaled_estimate.round();
        if (scaled_estimate - numerator).abs() > 1e-7
            || numerator.abs() > MAX_EXPONENT as f64
            || numerator == 0.0
        {
            continue;
        }
        let numerator = numerator as i64;
        let lhs = exact_integer_power(value, denominator as u64)?;
        let rhs = exact_integer_power(base, numerator.unsigned_abs())?;
        if if numerator < 0 {
            lhs * rhs == BigDecimal::from(1)
        } else {
            lhs == rhs
        } {
            return Some((numerator, denominator));
        }
        break;
    }
    None
}

fn working_context(context: Context, extra: u64, rounding: Rounding) -> Result<Context> {
    Context::new(
        (context.precision.get() + extra).min(MAX_DIGITS as u64) as u32,
        rounding,
    )
}

fn finite(value: Value) -> Result<Decimal> {
    if let Value::Finite(number) = value {
        Ok(number)
    } else {
        Err(DecimalError::OutOfRange)
    }
}

fn hyperbolic_tangent(value: Value, context: Context) -> Result<Value> {
    match &value {
        Value::Finite(number) if number.is_zero() => Ok(value),
        Value::Finite(number) => {
            let magnitude = number.0.abs();
            if magnitude > BigDecimal::from(24_000) {
                return Err(DecimalError::OutOfRange);
            }
            if magnitude >= BigDecimal::from(23_000) {
                return Value::parse(if number.is_negative() { "-1" } else { "1" });
            }
            let working = working_context(context, 7, Rounding::Down)?;
            let numerator = finite(approximate("sinh", &value, None, working)?)?;
            let denominator = finite(approximate("cosh", &value, None, working)?)?;
            numerator.div(&denominator, context).map(Value::Finite)
        }
        Value::Infinity(negative) => Value::parse(if *negative { "-1" } else { "1" }),
        Value::Nan => Ok(Value::Nan),
    }
}

fn tangent(value: Value, context: Context) -> Result<Value> {
    let Value::Finite(ref number) = value else {
        return Ok(Value::Nan);
    };
    if number.is_zero() {
        return Ok(value);
    }
    if let Some(result) = tiny_result("tan", number, context)? {
        return Ok(Value::Finite(result));
    }
    let working = working_context(context, 10, Rounding::Down)?;
    let sine = finite(approximate("sin", &value, None, working)?)?;
    let cosine = finite(approximate("cos", &value, None, working)?)?;
    let magnitude = Decimal(sine.0.abs(), false);
    let squared = magnitude.times(&magnitude, working)?;
    let remaining = Decimal::parse("1")?.minus(&squared, working)?;
    let denominator = square_root(&remaining.0, working)?;
    let negative = sine.is_negative() != cosine.is_negative();
    if denominator.is_zero() {
        return Ok(Value::Infinity(negative));
    }
    let rounded = magnitude.div(&denominator, working_context(context, 10, Rounding::Up)?)?;
    let signed = if negative { -rounded.0 } else { rounded.0 };
    context.finish(signed).map(Value::Finite)
}

fn inverse_circular(method: &str, value: Value, context: Context) -> Result<Value> {
    if let Value::Finite(ref number) = value {
        let magnitude = number.0.abs();
        let one = Decimal::parse("1")?;
        let use_decimal_working_precision = if method == "asin" {
            !number.is_zero() && adjusted_exponent(&number.0) >= -MAX_EXPONENT / 2
        } else {
            magnitude > BigDecimal::new(BigInt::from(99), 2)
        };
        if magnitude < one.0 && use_decimal_working_precision {
            let working = working_context(context, 6, Rounding::Down)?;
            let argument = if method == "asin" {
                let radicand = one.minus(&number.times(number, working)?, working)?;
                let base = square_root(&radicand.0, working)?.plus(&one, working)?;
                number.div(&base, working)?
            } else {
                let difference = one.minus(number, working)?;
                let sum = one.plus(number, working)?;
                square_root(&difference.div(&sum, working)?.0, working)?
            };
            let angle = finite(approximate(
                "atan",
                &Value::Finite(argument),
                None,
                working,
            )?)?;
            return angle
                .times(&Decimal::parse("2")?, context)
                .map(Value::Finite);
        }
    }
    approximate(method, &value, None, context)
}

fn approximate(method: &str, lhs: &Value, rhs: Option<&Value>, context: Context) -> Result<Value> {
    let mut context = context;
    if (matches!(method, "asin" | "atan")
        && matches!(lhs, Value::Finite(x) if x.0 == BigDecimal::from(-1)))
        || (method == "atan" && matches!(lhs, Value::Infinity(true)))
    {
        context.rounding = match context.rounding {
            Rounding::Ceil => Rounding::Floor,
            Rounding::Floor => Rounding::Ceil,
            other => other,
        };
    }
    let input_digits = |value: &Value| match value {
        Value::Finite(x) => x.0.decimal_digit_count() as usize,
        _ => 0,
    };
    let mut digits = input_digits(lhs).max(rhs.map_or(0, input_digits));
    if let Value::Finite(x) = lhs {
        if x.is_zero()
            && matches!(
                method,
                "sin" | "tan" | "asin" | "atan" | "sinh" | "tanh" | "asinh" | "atanh"
            )
        {
            return Value::parse(if x.is_negative() { "-0" } else { "0" });
        }
        if let Some(result) = tiny_result(method, x, context)? {
            return Ok(Value::Finite(result));
        }
        if matches!(method, "exp" | "sinh" | "cosh" | "tanh")
            && x.0.abs() > BigDecimal::from(24_000)
        {
            return Err(DecimalError::OutOfRange);
        }
        if matches!(method, "sin" | "cos" | "tan") {
            let exponent = adjusted_exponent(&x.0).max(0) as usize;
            if exponent + context.precision.get() as usize > 1_000 {
                return Err(DecimalError::OutOfRange);
            }
            if method == "sin"
                && let Some(value) = crate::sine::bounded_sine(x, exponent, context)
            {
                return Ok(Value::Finite(value));
            }
            digits += exponent;
        }
    }
    with_constants(|cache| {
        converged(context, digits, |bits| {
            let x = lhs.float(bits, cache);
            let y = rhs.map(|value| value.float(bits, cache));
            let p = bits;
            let r = INTERNAL_ROUND;
            let result = match method {
                "pow" => {
                    let exponent = y.as_ref().ok_or(DecimalError::InvalidInput)?;
                    let mut magnitude = x;
                    magnitude.set_sign(Sign::Pos);
                    let mut result = magnitude
                        .ln(p, r, cache)
                        .mul(exponent, p, r)
                        .exp(p, r, cache);
                    if lhs.sign()
                        && matches!(rhs, Some(Value::Finite(value)) if decimal_odd(&value.0))
                    {
                        result.set_sign(Sign::Neg);
                    }
                    result
                }
                "exp" => x.exp(p, r, cache),
                "ln" => x.ln(p, r, cache),
                "log" => {
                    let base = y.as_ref().ok_or(DecimalError::InvalidInput)?;
                    x.ln(p, r, cache).div(&base.ln(p, r, cache), p, r)
                }
                "sin" => x.sin(p, r, cache),
                "cos" => x.cos(p, r, cache),
                "tan" => x.tan(p, r, cache),
                "asin" => x.asin(p, r, cache),
                "acos" => x.acos(p, r, cache),
                "atan" => x.atan(p, r, cache),
                "sinh" => x.sinh(p, r, cache),
                "cosh" => x.cosh(p, r, cache),
                "tanh" => x.tanh(p, r, cache),
                "asinh" => x.asinh(p, r, cache),
                "acosh" => x.acosh(p, r, cache),
                "atanh" => x.atanh(p, r, cache),
                _ => return Err(DecimalError::InvalidInput),
            };
            float_wire(&result, context, cache)
        })
    })
    .and_then(|wire| Value::parse(&wire))
}

fn tiny_result(method: &str, value: &Decimal, context: Context) -> Result<Option<Decimal>> {
    if value.is_zero() {
        return Ok(None);
    }
    let exponent = adjusted_exponent(&value.0);
    let precision = context.precision.get() as i64;
    let (anchor, scale, negative) = match method {
        "exp" if exponent < -precision - 4 => {
            (BigDecimal::from(1), precision + 3, value.is_negative())
        }
        "cos" | "cosh" if exponent * 2 < -precision - 6 => {
            (BigDecimal::from(1), precision + 3, method == "cos")
        }
        "sin" | "tan" | "asin" | "atan" | "sinh" | "tanh" | "asinh" | "atanh" => {
            let digits = precision.max(value.0.decimal_digit_count() as i64);
            if exponent * 2 >= -digits - 6 {
                return Ok(None);
            }
            let away_from_zero = matches!(method, "tan" | "asin" | "sinh" | "atanh")
                || method == "asinh" && value.is_negative();
            (
                value.0.clone(),
                digits + 3 - exponent,
                value.is_negative() == away_from_zero,
            )
        }
        _ => return Ok(None),
    };
    let delta = BigDecimal::new(BigInt::from(if negative { -1 } else { 1 }), scale);
    context.finish(anchor + delta).map(Some)
}

fn with_constants<T>(action: impl FnOnce(&mut Consts) -> Result<T>) -> Result<T> {
    CONSTANTS.with(|cell| {
        let mut slot = cell.borrow_mut();
        if slot.is_none() {
            *slot = Some(Consts::new().map_err(|_| DecimalError::OutOfRange)?);
        }
        action(slot.as_mut().ok_or(DecimalError::OutOfRange)?)
    })
}

fn converged(
    context: Context,
    digits: usize,
    mut compute: impl FnMut(usize) -> Result<String>,
) -> Result<String> {
    let basis = (context.precision.get() as usize).max(digits) * 4;
    let mut previous = compute(basis + 128)?;
    for guard in [256, 512, 1024, 2048] {
        let result = compute(basis + guard)?;
        if result == previous {
            return Ok(result);
        }
        previous = result;
    }
    Err(DecimalError::OutOfRange)
}

fn float_wire(value: &BigFloat, context: Context, cache: &mut Consts) -> Result<String> {
    if value.is_nan() {
        return Ok("NaN".into());
    }
    if value.is_inf() {
        return Ok(if value.is_inf_neg() {
            "-Infinity"
        } else {
            "Infinity"
        }
        .into());
    }
    let negative = value.sign() == Some(Sign::Neg);
    if value.is_zero() {
        return Ok(if negative { "-0" } else { "0" }.into());
    }
    if value
        .exponent()
        .is_some_and(|exponent| i64::from(exponent).abs() > (MAX_EXPONENT + 2) * 4)
    {
        return Err(DecimalError::OutOfRange);
    }
    let text = value
        .format(Radix::Dec, INTERNAL_ROUND, cache)
        .map_err(|_| DecimalError::OutOfRange)?;
    let number = text.parse().map_err(|_| DecimalError::InvalidInput)?;
    Ok(context.finish(number)?.to_wire_string())
}
