use napi::{Env, Error, JsRangeError, JsTypeError, Result, Status, bindgen_prelude::ClassInstance};
use napi_derive::napi;
use rs_decimal_core::{
    ChargeError, Context, Decimal, DecimalError, Rounding,
    calculate_charge_atoms as core_charge_atoms,
};

type CoreResult<T> = std::result::Result<T, DecimalError>;

#[napi]
pub const MAX_CHAIN_STEPS: u32 = 8;
#[napi]
pub const MAX_CHAIN_LITERAL_LENGTH: u32 = 18;

#[napi]
pub enum ArithmeticOperation {
    Plus,
    Minus,
    Times,
    Div,
}

impl ArithmeticOperation {
    fn apply(&self, lhs: &Decimal, rhs: &Decimal, context: Context) -> CoreResult<Decimal> {
        match self {
            Self::Plus => lhs.plus(rhs, context),
            Self::Minus => lhs.minus(rhs, context),
            Self::Times => lhs.times(rhs, context),
            Self::Div => lhs.div(rhs, context),
        }
    }
}

#[napi]
pub struct NativeDecimal {
    value: Decimal,
}

#[napi]
impl NativeDecimal {
    #[napi(constructor)]
    pub fn new(env: Env, input: String) -> Result<Self> {
        js_result(env, Decimal::parse(&input).map(Self::from))
    }

    #[napi]
    pub fn calculate(
        &self,
        env: Env,
        other: ClassInstance<NativeDecimal>,
        operation: ArithmeticOperation,
        precision: u32,
        rounding: u32,
    ) -> Result<Self> {
        js_result(
            env,
            context(precision, rounding)
                .and_then(|context| operation.apply(&self.value, &other.as_ref().value, context))
                .map(Self::from),
        )
    }

    #[napi]
    pub fn sum(
        env: Env,
        values: Vec<ClassInstance<NativeDecimal>>,
        precision: u32,
        rounding: u32,
    ) -> Result<Self> {
        js_result(
            env,
            context(precision, rounding)
                .and_then(|context| {
                    Decimal::sum(values.iter().map(|entry| &entry.as_ref().value), context)
                })
                .map(Self::from),
        )
    }

    #[napi]
    pub fn stringify(&self) -> String {
        self.value.to_wire_string()
    }
}

impl From<Decimal> for NativeDecimal {
    fn from(value: Decimal) -> Self {
        Self { value }
    }
}

#[napi]
pub fn format_chain(env: Env, program: String, precision: u32, rounding: u32) -> Result<String> {
    js_result(
        env,
        context(precision, rounding)
            .and_then(|context| execute_chain(&program, context))
            .map(|value| value.to_wire_string()),
    )
}

#[napi]
pub fn canonicalize(env: Env, input: String) -> Result<String> {
    js_result(
        env,
        Decimal::parse(&input).map(|value| value.to_wire_string()),
    )
}

#[napi]
pub fn calculate_pair(
    env: Env,
    left: String,
    right: String,
    operation: ArithmeticOperation,
    precision: u32,
    rounding: u32,
) -> Result<String> {
    js_result(
        env,
        context(precision, rounding).and_then(|context| {
            let left = Decimal::parse(&left)?;
            let right = Decimal::parse(&right)?;
            if matches!(operation, ArithmeticOperation::Div) && right.is_zero() {
                return Ok(if left.is_zero() {
                    "NaN"
                } else if left.is_negative() != right.is_negative() {
                    "-Infinity"
                } else {
                    "Infinity"
                }
                .to_owned());
            }
            operation
                .apply(&left, &right, context)
                .map(|value| value.to_wire_string())
        }),
    )
}

#[napi]
pub fn compare_pair(env: Env, left: String, right: String) -> Result<i32> {
    js_result(
        env,
        Decimal::parse(&left)
            .and_then(|left| Ok(left.compared_to(&Decimal::parse(&right)?) as i32)),
    )
}

#[napi]
pub fn modulo_pair(
    env: Env,
    left: String,
    right: String,
    precision: u32,
    rounding: u32,
    mode: u32,
) -> Result<String> {
    js_result(
        env,
        context(precision, rounding).and_then(|context| {
            let left = Decimal::parse(&left)?;
            let right = Decimal::parse(&right)?;
            if right.is_zero() {
                return Ok("NaN".to_owned());
            }
            left.modulo(&right, context, mode)
                .map(|value| value.to_wire_string())
        }),
    )
}

#[napi]
pub fn round_places(env: Env, input: String, places: u32, rounding: u32) -> Result<String> {
    js_result(
        env,
        Decimal::parse(&input).and_then(|value| {
            value
                .to_decimal_places(places, Rounding::try_from(rounding)?)
                .map(|value| value.to_wire_string())
        }),
    )
}

#[napi]
pub fn round_digits(env: Env, input: String, digits: u32, rounding: u32) -> Result<String> {
    js_result(
        env,
        context(digits, rounding).and_then(|context| {
            Decimal::parse(&input)?
                .to_significant_digits(context)
                .map(|value| value.to_wire_string())
        }),
    )
}

#[napi]
pub fn extended(
    env: Env,
    method: String,
    input: String,
    operand: Option<String>,
    precision: u32,
    rounding: u32,
) -> Result<String> {
    js_result(
        env,
        context(precision, rounding).and_then(|context| {
            rs_decimal_core::extended(&method, &input, operand.as_deref(), context)
        }),
    )
}

#[napi]
pub fn hypot(env: Env, inputs: Vec<String>, precision: u32, rounding: u32) -> Result<String> {
    js_result(
        env,
        context(precision, rounding).and_then(|context| rs_decimal_core::hypot(&inputs, context)),
    )
}

#[napi]
pub fn format_fixed(env: Env, input: String, places: Option<u32>, rounding: u32) -> Result<String> {
    js_result(
        env,
        Decimal::parse(&input)
            .and_then(|value| value.to_fixed(places, Rounding::try_from(rounding)?)),
    )
}

#[napi]
pub fn sum_strings(env: Env, packed: String, precision: u32, rounding: u32) -> Result<String> {
    js_result(
        env,
        context(precision, rounding)
            .and_then(|context| {
                let values = packed
                    .split('\n')
                    .map(Decimal::parse)
                    .collect::<CoreResult<Vec<_>>>()?;
                Decimal::sum(&values, context)
            })
            .map(|value| value.to_wire_string()),
    )
}

#[napi]
pub fn sum_text_values(
    env: Env,
    inputs: Vec<String>,
    precision: u32,
    rounding: u32,
) -> Result<String> {
    js_result(
        env,
        context(precision, rounding).and_then(|context| {
            let values = inputs
                .iter()
                .map(|input| Decimal::parse(input))
                .collect::<CoreResult<Vec<_>>>()?;
            Decimal::sum(&values, context).map(|value| value.to_wire_string())
        }),
    )
}

#[napi(object)]
pub struct NativeChargeTerm {
    pub factors: Vec<String>,
    pub divisor: Option<String>,
}

#[napi]
pub fn calculate_charge_atoms(env: Env, terms: Vec<NativeChargeTerm>) -> Result<String> {
    core_charge_atoms(
        terms
            .iter()
            .map(|term| (term.factors.as_slice(), term.divisor.as_deref())),
    )
    .map_err(|error| {
        let invalid_input = matches!(
            error,
            ChargeError::EmptyFactors | ChargeError::Decimal(DecimalError::InvalidInput)
        );
        js_error(env, error.to_string(), invalid_input)
    })
}

fn execute_chain(program: &str, context: Context) -> CoreResult<Decimal> {
    let max_steps = MAX_CHAIN_STEPS as usize;
    let literal_length = MAX_CHAIN_LITERAL_LENGTH as usize;
    if program.len() > literal_length + max_steps * (literal_length + 2) {
        return Err(DecimalError::InvalidInput);
    }
    let mut lines = program.split('\n');
    let input = lines.next().ok_or(DecimalError::InvalidInput)?;
    let mut value = Decimal::parse(input)?;
    for (index, step) in lines.enumerate() {
        if index >= max_steps {
            return Err(DecimalError::InvalidInput);
        }
        let (operator, input) = step.split_at_checked(1).ok_or(DecimalError::InvalidInput)?;
        let operation = match operator {
            "+" => ArithmeticOperation::Plus,
            "-" => ArithmeticOperation::Minus,
            "*" => ArithmeticOperation::Times,
            "/" => ArithmeticOperation::Div,
            _ => return Err(DecimalError::InvalidInput),
        };
        value = operation.apply(&value, &Decimal::parse(input)?, context)?;
    }
    Ok(value)
}

fn context(precision: u32, rounding: u32) -> CoreResult<Context> {
    Context::new(precision, Rounding::try_from(rounding)?)
}

fn js_result<T>(env: Env, result: CoreResult<T>) -> Result<T> {
    result.map_err(|error| {
        if error == DecimalError::InvalidInput {
            Error::new(Status::InvalidArg, "[DecimalError] Invalid argument")
        } else {
            js_error(env, error.to_string(), false)
        }
    })
}

fn js_error(env: Env, message: String, invalid_input: bool) -> Error {
    let native_error = Error::new(Status::InvalidArg, message);
    let exception = if invalid_input {
        JsTypeError::from(native_error).into_unknown(env)
    } else {
        JsRangeError::from(native_error).into_unknown(env)
    };
    Error::from(exception)
}
