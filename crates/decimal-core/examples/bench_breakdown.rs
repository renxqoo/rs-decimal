use rs_decimal_core::{Context, Decimal, Rounding};
use std::{hint::black_box, time::Instant};

fn parse(inputs: &[String]) -> Vec<Decimal> {
    inputs
        .iter()
        .map(|input| Decimal::parse(input).unwrap())
        .collect()
}

fn calculate(operation: &str, values: &[Decimal], context: Context) -> Decimal {
    match operation {
        "addition" => values[0].plus(&values[1], context).unwrap(),
        "chain" => values[0]
            .plus(&values[1], context)
            .unwrap()
            .times(&values[2], context)
            .unwrap()
            .div(&values[3], context)
            .unwrap(),
        "sum" => Decimal::sum(values, context).unwrap(),
        _ => unreachable!(),
    }
}

fn median_time<T>(iterations: usize, run: impl Fn() -> T) -> f64 {
    for _ in 0..iterations.min(10_000) {
        black_box(run());
    }
    let mut samples = [0.0; 5];
    for sample in &mut samples {
        let start = Instant::now();
        for _ in 0..iterations {
            black_box(run());
        }
        *sample = start.elapsed().as_secs_f64() * 1_000_000.0 / iterations as f64;
    }
    samples.sort_by(f64::total_cmp);
    samples[2]
}

fn main() {
    let mut args = std::env::args().skip(1);
    let operation = args.next().unwrap();
    let iterations: usize = args.next().unwrap().parse().unwrap();
    let inputs: Vec<_> = args.collect();
    let context = Context::new(20, Rounding::HalfUp).unwrap();
    let values = parse(&inputs);
    let result = calculate(&operation, &values, context);
    println!(
        "{:.6}\t{:.6}\t{:.6}\t{:.6}",
        median_time(iterations, || parse(black_box(&inputs))),
        median_time(iterations, || calculate(
            &operation,
            black_box(&values),
            context
        )),
        median_time(iterations, || black_box(&result).to_decimal_string()),
        median_time(iterations, || {
            let parsed = parse(black_box(&inputs));
            calculate(&operation, &parsed, context).to_decimal_string()
        }),
    );
    println!("{}", result.to_decimal_string());
}
