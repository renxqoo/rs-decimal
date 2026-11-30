use super::{Decimal, DecimalError};
use bigdecimal::{Signed, Zero, num_bigint::BigInt};
use num_integer::Integer;
use std::fmt;

const ATOM_PLACES: u32 = 18;
const MAX_ATOM_DIGITS: u32 = 38;
const MAX_WORKING_BITS: u64 = 1 << 20;
const MAX_POWER_OF_TEN_EXPONENT: u64 = 315_652;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChargeError {
    Decimal(DecimalError),
    EmptyFactors,
    NegativeFactor,
    NonPositiveDivisor,
    WorkingRange,
    AtomOverflow,
}

impl fmt::Display for ChargeError {
    fn fmt(&self, output: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Decimal(error) => error.fmt(output),
            Self::EmptyFactors => output.write_str("A charge term requires at least one factor"),
            Self::NegativeFactor => output.write_str("Charge factors must be nonnegative"),
            Self::NonPositiveDivisor => output.write_str("Charge divisors must be positive"),
            Self::WorkingRange => {
                output.write_str("Charge exceeds the supported exact arithmetic size")
            }
            Self::AtomOverflow => output.write_str("Charge exceeds NUMERIC(38,0)"),
        }
    }
}

impl std::error::Error for ChargeError {}

impl From<DecimalError> for ChargeError {
    fn from(error: DecimalError) -> Self {
        Self::Decimal(error)
    }
}

pub fn calculate_charge_atoms<'a>(
    terms: impl IntoIterator<Item = (&'a [String], Option<&'a str>)>,
) -> Result<String, ChargeError> {
    let ten = BigInt::from(10u8);
    let mut total = Rational::zero();
    for (factors, divisor) in terms {
        total = total.add(Rational::from_term(factors, divisor, &ten)?)?;
    }
    let atoms =
        checked_product(total.numerator, &ten.pow(ATOM_PLACES))?.div_ceil(&total.denominator);
    if atoms >= ten.pow(MAX_ATOM_DIGITS) {
        return Err(ChargeError::AtomOverflow);
    }
    Ok(atoms.to_string())
}

fn checked_size(value: BigInt) -> Result<BigInt, ChargeError> {
    if value.bits() > MAX_WORKING_BITS {
        return Err(ChargeError::WorkingRange);
    }
    Ok(value)
}

fn checked_product(left: BigInt, right: &BigInt) -> Result<BigInt, ChargeError> {
    if left.bits().saturating_add(right.bits()) > MAX_WORKING_BITS + 1 {
        return Err(ChargeError::WorkingRange);
    }
    checked_size(left * right)
}

struct Rational {
    numerator: BigInt,
    denominator: BigInt,
}

impl Rational {
    fn zero() -> Self {
        Self {
            numerator: BigInt::zero(),
            denominator: BigInt::from(1u8),
        }
    }

    fn from_term(
        factors: &[String],
        divisor: Option<&str>,
        ten: &BigInt,
    ) -> Result<Self, ChargeError> {
        if factors.is_empty() {
            return Err(ChargeError::EmptyFactors);
        }
        let mut numerator = BigInt::from(1u8);
        let mut scale = 0i64;
        for factor in factors {
            let (coefficient, factor_scale) = Decimal::parse(factor)?.0.into_bigint_and_scale();
            if coefficient.is_negative() {
                return Err(ChargeError::NegativeFactor);
            }
            numerator = checked_product(numerator, &coefficient)?;
            scale += factor_scale;
        }
        let mut denominator = BigInt::from(1u8);
        if let Some(divisor) = divisor {
            let (coefficient, divisor_scale) = Decimal::parse(divisor)?.0.into_bigint_and_scale();
            if coefficient.is_zero() || coefficient.is_negative() {
                return Err(ChargeError::NonPositiveDivisor);
            }
            denominator = coefficient;
            scale -= divisor_scale;
        }
        if numerator.is_zero() {
            return Ok(Self::zero());
        }
        if scale != 0 {
            let exponent = scale.unsigned_abs();
            if exponent > MAX_POWER_OF_TEN_EXPONENT {
                return Err(ChargeError::WorkingRange);
            }
            let power = ten.pow(exponent as u32);
            if scale > 0 {
                denominator = checked_product(denominator, &power)?;
            } else {
                numerator = checked_product(numerator, &power)?;
            }
        }
        Ok(Self::reduced(numerator, denominator))
    }

    fn reduced(numerator: BigInt, denominator: BigInt) -> Self {
        let divisor = numerator.gcd(&denominator);
        Self {
            numerator: numerator / &divisor,
            denominator: denominator / divisor,
        }
    }

    fn add(self, other: Self) -> Result<Self, ChargeError> {
        if self.numerator.is_zero() {
            return Ok(other);
        }
        if other.numerator.is_zero() {
            return Ok(self);
        }
        let shared = self.denominator.gcd(&other.denominator);
        let left_multiplier = &other.denominator / &shared;
        let right_multiplier = &self.denominator / shared;
        let numerator = checked_size(
            checked_product(self.numerator, &left_multiplier)?
                + checked_product(other.numerator, &right_multiplier)?,
        )?;
        let denominator = checked_product(self.denominator, &left_multiplier)?;
        Ok(Self::reduced(numerator, denominator))
    }
}
