use rs_decimal_core::{Context, Decimal, DecimalError, Rounding};
use std::cmp::Ordering;

fn decimal(input: &str) -> Decimal {
    Decimal::parse(input).unwrap()
}

#[test]
fn ordering_preserves_digits_past_js_integer_precision() {
    let first = decimal("9007199254740993.000000000000000001");
    let second = decimal("9007199254740993.000000000000000002");
    assert_eq!(first.compared_to(&second), Ordering::Less);
}

#[test]
fn division_accounts_for_operand_scales_in_both_directions() {
    let context = Context::new(6, Rounding::HalfUp).unwrap();
    let small = decimal("0.0025");
    let large = decimal("2000");
    assert_eq!(
        large.div(&small, context).unwrap().to_decimal_string(),
        "800000"
    );
    assert_eq!(
        small.div(&large, context).unwrap().to_decimal_string(),
        "0.00000125"
    );
}

#[test]
fn directed_division_can_round_up_with_a_zero_guard_digit() {
    let context = Context::new(1, Rounding::Ceil).unwrap();
    let almost_one = decimal("100000001");
    let denominator = decimal("100000000");
    assert_eq!(
        almost_one
            .div(&denominator, context)
            .unwrap()
            .to_decimal_string(),
        "2"
    );
}

#[test]
fn rust_callers_receive_typed_errors_for_invalid_operations() {
    let context = Context::new(20, Rounding::HalfUp).unwrap();
    assert_eq!(
        decimal("1").div(&decimal("0"), context),
        Err(DecimalError::DivisionByZero)
    );
    assert_eq!(Decimal::parse("1e10001"), Err(DecimalError::OutOfRange));
    assert!(matches!(
        Context::new(0, Rounding::HalfUp),
        Err(DecimalError::InvalidPrecision)
    ));
}
