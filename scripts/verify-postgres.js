import assert from "node:assert/strict";
import { SQL } from "bun";
import Decimal, { calculateChargeAtoms } from "../index.js";

const url = process.argv[2];
assert.ok(url, "Pass a PostgreSQL connection URL");
const sql = new SQL(url, { max: 1 });
const plain = Decimal.clone({ toExpNeg: -30 });
const cases = [
  ["1e-18", "0.000000000000000001", "1"],
  ["-1e-18", "-0.000000000000000001", "-1"],
  ["99999999999999999999.999999999999999999", "99999999999999999999.999999999999999999", "99999999999999999999999999999999999999"],
  ["9007199254740993.123456789012345678", "9007199254740993.123456789012345678", "9007199254740993123456789012345678"],
];
try {
  await sql`CREATE TEMP TABLE rs_decimal_verification (
    id integer PRIMARY KEY,
    balance numeric(38,18) NOT NULL,
    atoms numeric(38,0) NOT NULL
  )`;
  for (const [index, [literal, fixed, atoms]] of cases.entries()) {
    const decimals = [new Decimal(literal), new plain(literal)];
    for (const [variant, decimal] of decimals.entries()) {
      const id = index * 2 + variant;
      const document = JSON.parse(JSON.stringify({ balance: decimal }));
      const atomText = BigInt(new plain(document.balance).toFixed(18).replace(".", "")).toString();
      assert.equal(atomText, atoms);
      await sql`INSERT INTO rs_decimal_verification (id, balance, atoms)
        VALUES (${id}, ${document.balance}::numeric, ${atomText}::numeric)`;
      const [row] = await sql`SELECT balance, atoms, balance::text AS balance_text, atoms::text AS atoms_text
        FROM rs_decimal_verification WHERE id = ${id}`;
      assert.equal(row.balance, fixed);
      assert.equal(row.atoms, atoms);
      assert.equal(row.balance_text, fixed);
      assert.equal(row.atoms_text, atoms);
      assert.ok(new Decimal(row.balance).eq(decimal));
      assert.equal(new Decimal(row.balance).toFixed(18), fixed);
      assert.deepEqual(JSON.parse(JSON.stringify({ balance: new Decimal(row.balance) })), {
        balance: new Decimal(literal).toString(),
      });
    }
  }
  const billAtoms = calculateChargeAtoms([{ factors: ["1.00000000000000000000001", 1n] }]);
  const document = JSON.parse(JSON.stringify({ atoms: billAtoms }));
  const id = cases.length * 2;
  await sql`INSERT INTO rs_decimal_verification (id, balance, atoms)
    VALUES (${id}, ${"1.000000000000000001"}::numeric, ${document.atoms}::numeric)`;
  const [bill] = await sql`SELECT balance, atoms FROM rs_decimal_verification WHERE id = ${id}`;
  assert.equal(bill.atoms, "1000000000000000001");
  assert.equal(bill.balance, "1.000000000000000001");
  const [{ server_version }] = await sql`SHOW server_version`;
  console.log(JSON.stringify({ cases: id + 1, version: server_version, types: ["numeric(38,18)", "numeric(38,0)"] }));
} finally {
  await sql.close();
}
