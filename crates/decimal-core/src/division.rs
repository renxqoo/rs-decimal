use super::Context;
use bigdecimal::{
    BigDecimal, ToPrimitive, Zero,
    num_bigint::{BigInt, BigUint, Sign},
};
use num_integer::Integer;

pub(super) fn divide(lhs: &BigDecimal, rhs: &BigDecimal, context: Context) -> BigDecimal {
    let (left, left_scale) = lhs.as_bigint_and_scale();
    let (right, right_scale) = rhs.as_bigint_and_scale();
    let sign = if left.sign() == right.sign() {
        Sign::Plus
    } else {
        Sign::Minus
    };
    let left = left.magnitude();
    let right = right.magnitude();
    let digit_difference = lhs.decimal_digit_count() as i64 - rhs.decimal_digit_count() as i64;
    let ten = BigUint::from(10u32);
    let power_of_ten = |exponent: i64| ten.pow(exponent as u32);
    let below_power = if digit_difference >= 0 {
        left < &(right * power_of_ten(digit_difference))
    } else {
        &(left * power_of_ten(-digit_difference)) < right
    };
    let ratio_exponent = digit_difference - i64::from(below_power);
    let power = context.precision.get() as i64 - ratio_exponent;
    let (quotient, remainder) = if power >= 0 {
        (left * power_of_ten(power)).div_rem(right)
    } else {
        left.div_rem(&(right * power_of_ten(-power)))
    };
    let (mut kept, guard) = quotient.div_rem(&ten);
    let last_digit = (&kept % &ten).to_u8().unwrap();
    let guard_digit = guard.to_u8().unwrap();
    let mode = context.rounding.for_sign(sign == Sign::Minus);
    if mode.round_pair(sign, (last_digit, guard_digit), remainder.is_zero()) != last_digit {
        kept += 1u32;
    }
    let scale = power - 1 + left_scale - right_scale;
    BigDecimal::new(BigInt::from_biguint(sign, kept), scale)
}
