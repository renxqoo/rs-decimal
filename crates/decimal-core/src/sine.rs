use crate::{Context, Decimal};
use bigdecimal::{
    BigDecimal, Zero,
    num_bigint::{BigInt, BigUint, Sign},
};
use num_integer::Integer;

const HALF_PI_COEFFICIENT: &str = concat!(
    "1570796326794896619231321691639751442098584699687552910487472296153908203143",
    "1044993140174126710585339910740432566411533235469223047752911158626797040642",
    "4055872514205135096926055277982231147447746519098221440548783296672306423782",
    "4116893391582635600954572824283461730174305227163324106696803630124570636862",
    "2935033031577940874407604604814146270458576821839462951800056652652744102332",
    "6069207347597075580471652863518287979597654609305869096630589655255927403723",
    "1189981374783675942876362445613969091505974564916836681220328321543010697473",
    "1976123685953510899304718513852696085881465883761923374092338347025660002840",
    "6357263178041389288567137889480458681858936073422045061247671507327479268552",
    "5396139844629461771009978056064510980432017209079906814887385654980259353605",
    "6749999991864890249755298658664080481592975122297276734541513212611541266723",
    "4251763096559408550500156891937644329376660419071030858883457365179912674521",
    "4377734365579781431941176893796875978890928890266085613403306500963938305597",
    "9546082100994690476286005327429316394329680766909139841151509760176509264",
);

pub(super) fn bounded_sine(value: &Decimal, exponent: usize, context: Context) -> Option<Decimal> {
    let precision = context.precision.get() as usize;
    if precision > 96 || (precision <= 20 && exponent < 2) {
        return None;
    }
    sine_at_scale(value, exponent, precision + 10, context)
        .or_else(|| sine_at_scale(value, exponent, precision + 38, context))
}

fn power_of_ten(exponent: usize) -> BigUint {
    BigUint::from(10u8).pow(exponent as u32)
}

fn sine_at_scale(
    value: &Decimal,
    exponent: usize,
    scale: usize,
    context: Context,
) -> Option<Decimal> {
    let reduction_digits = exponent + 8;
    let reduction_scale = scale + reduction_digits;
    let half_pi =
        BigUint::parse_bytes(HALF_PI_COEFFICIENT.as_bytes().get(..=reduction_scale)?, 10)?;
    let (coefficient, value_scale) = value.0.as_bigint_and_scale();
    let shift = reduction_scale as i64 - value_scale;
    let angle = if shift >= 0 {
        coefficient.magnitude() * power_of_ten(shift as usize)
    } else {
        coefficient.magnitude() / power_of_ten(shift.unsigned_abs() as usize)
    };
    let (quotient, mut remainder) = angle.div_rem(&half_pi);
    let mut quadrant = quotient.iter_u32_digits().next().unwrap_or(0) & 3;
    let negative_remainder = (&remainder << 1usize) >= half_pi;
    if negative_remainder {
        quadrant = (quadrant + 1) & 3;
        remainder = half_pi - remainder;
    }

    let bits = (scale * 3_322).div_ceil(1_000);
    let unit = BigUint::from(1u8) << bits;
    let reduced = (remainder << bits) / power_of_ten(reduction_scale);
    if reduced >= unit {
        return None;
    }
    let cosine = quadrant & 1 != 0;
    let negative = value.is_negative() ^ (quadrant & 2 != 0) ^ (!cosine && negative_remainder);
    let (magnitude, order) = taylor(reduced, unit, bits, cosine);
    let magnitude = (magnitude * power_of_ten(scale)) >> bits;
    let radius = BigUint::from(4 * (order + 2) + 1);
    if magnitude <= radius {
        return None;
    }
    let sign = if negative { Sign::Minus } else { Sign::Plus };
    let round = |bound| {
        context.finish(BigDecimal::new(
            BigInt::from_biguint(sign, bound),
            scale as i64,
        ))
    };
    let inner = round(&magnitude - &radius).ok()?;
    let outer = round(magnitude + radius).ok()?;
    (inner == outer).then_some(inner)
}

fn taylor(angle: BigUint, unit: BigUint, bits: usize, cosine: bool) -> (BigUint, u32) {
    let square = (&angle * &angle) >> bits;
    let mut order = if cosine { 0 } else { 1 };
    let mut term = if cosine { unit } else { angle };
    let mut sum = term.clone();
    let mut subtract = true;
    loop {
        order += 2;
        term = ((&term * &square) >> bits) / (order * (order - 1));
        if term.is_zero() {
            return (sum, order);
        }
        if subtract {
            sum -= &term;
        } else {
            sum += &term;
        }
        subtract = !subtract;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn inverse_tangent_bounds(unit: &BigUint, inverse: u32) -> (BigUint, BigUint) {
        let mut denominator_power = BigUint::from(inverse);
        let mut low = BigUint::ZERO;
        let mut high = BigUint::ZERO;
        for index in 0u32.. {
            let (floor, remainder) = unit.div_rem(&(&denominator_power * (2 * index + 1)));
            let ceil = &floor + u32::from(!remainder.is_zero());
            if floor.is_zero() {
                return if index % 2 == 0 {
                    (low, high + ceil)
                } else {
                    (low - ceil, high)
                };
            }
            if index % 2 == 0 {
                low += floor;
                high += ceil;
            } else {
                low -= ceil;
                high -= floor;
            }
            denominator_power *= inverse * inverse;
        }
        unreachable!()
    }

    #[test]
    fn half_pi_digits_match_both_bounds_of_machins_identity() {
        let guard = power_of_ten(16);
        let unit = power_of_ten(HALF_PI_COEFFICIENT.len() - 1) * &guard;
        let (lo5, hi5) = inverse_tangent_bounds(&unit, 5);
        let (lo239, hi239) = inverse_tangent_bounds(&unit, 239);
        let lower = (lo5 * 8u32 - hi239 * 2u32) / &guard;
        let upper = (hi5 * 8u32 - lo239 * 2u32) / &guard;
        assert_eq!(lower, upper);
        assert_eq!(lower.to_str_radix(10), HALF_PI_COEFFICIENT);
    }
}
