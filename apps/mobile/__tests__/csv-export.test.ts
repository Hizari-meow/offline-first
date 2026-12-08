import { seedEntityId } from "../src/domain";
import {
  buildTransactionsCsv,
  formatAmountMajorCsv,
  sanitizeCsvCell,
  UTF8_BOM,
} from "../src/domain/csv-export";
import { seedDefaults } from "../src/db/seed";
import { migrate } from "../src/db/migrations";
import { exportTransactionsCsv } from "../src/features/export/csv";
import { createClock } from "../src/sync/clock";
import { deleteTransaction, saveTransaction } from "../src/features/transactions/actions";
import { saveWallet } from "../src/features/wallets/actions";
import { createInMemoryDb } from "./helpers/in-memory-sqlite";

describe("CSV export & formula injection prevention", () => {
  it("formats VND and USD amounts in major units using integer math", () => {
    expect(formatAmountMajorCsv(55_000, "VND")).toBe("55000");
    expect(formatAmountMajorCsv(0, "VND")).toBe("0");
    expect(formatAmountMajorCsv(1250, "USD")).toBe("12.50");
    expect(formatAmountMajorCsv(5, "USD")).toBe("0.05");
    expect(formatAmountMajorCsv(-105, "USD")).toBe("-1.05");
  });

  it("neutralizes =, +, -, @, and leading tab/space formula prefixes and RFC 4180 quotes", () => {
    expect(sanitizeCsvCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(sanitizeCsvCell("+1+1")).toBe("'+1+1");
    expect(sanitizeCsvCell("-100+cmd")).toBe("'-100+cmd");
    expect(sanitizeCsvCell("@SUM(1)")).toBe("'@SUM(1)");
    expect(sanitizeCsvCell("@SUM(1,2)")).toBe(`"'@SUM(1,2)"`);
    expect(sanitizeCsvCell('\t=HYPERLINK("http://evil")')).toBe(
      `"'` + `\t=HYPERLINK(""http://evil"")"`,
    );
    expect(sanitizeCsvCell("   +cmd")).toBe("'   +cmd");
    expect(sanitizeCsvCell('Cafe, "Sua da"\nGhi chu')).toBe('"Cafe, ""Sua da""\nGhi chu"');
    expect(sanitizeCsvCell(null)).toBe("");
  });

  it("prepends UTF-8 BOM for Excel Vietnamese rendering", () => {
    const csv = buildTransactionsCsv([
      {
        id: "tx-1",
        date: "2026-12-07",
        occurred_at: "2026-12-07T03:00:00.000Z",
        type: "expense",
        amount_minor: 55_000,
        currency: "VND",
        wallet_name: "Tiền mặt",
        to_wallet_name: null,
        category_name: "Ăn uống",
        note: "=CMD('calc')",
      },
    ]);
    expect(csv.startsWith(UTF8_BOM)).toBe(true);
    const lines = csv.slice(1).split("\r\n");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain(",55000,VND,Tiền mặt,,Ăn uống,'=CMD('calc')");
  });

  it("never prefixes app-generated negative numbers while neutralizing =, -, @ free-text cells and transfers", () => {
    const csv = buildTransactionsCsv([
      {
        id: "tx-neg-vnd",
        date: "2026-12-07",
        occurred_at: "2026-12-07T03:00:00.000Z",
        type: "expense",
        amount_minor: -55_000,
        currency: "VND",
        wallet_name: "-Ví âm",
        to_wallet_name: null,
        category_name: "@Ăn",
        note: "=SUM(1+1)",
      },
      {
        id: "tx-neg-usd-transfer",
        date: "2026-12-07",
        occurred_at: "2026-12-07T04:00:00.000Z",
        type: "transfer",
        amount_minor: -1250,
        currency: "USD",
        wallet_name: "Tiền mặt",
        to_wallet_name: "Ngân hàng",
        category_name: null,
        note: "-giam gia",
      },
    ]);
    const lines = csv.slice(1).split("\r\n");
    expect(lines[1]).toBe(
      "tx-neg-vnd,2026-12-07,2026-12-07T03:00:00.000Z,expense,-55000,VND,'-Ví âm,,'@Ăn,'=SUM(1+1)",
    );
    expect(lines[2]).toBe(
      "tx-neg-usd-transfer,2026-12-07,2026-12-07T04:00:00.000Z,transfer,-12.50,USD,Tiền mặt,Ngân hàng,,'-giam gia",
    );
  });

  it("exports live SQLite transactions (including transfers) and excludes soft-deleted rows", async () => {
    const db = createInMemoryDb();
    try {
      await migrate(db);
      await seedDefaults(db);
      let ms = Date.parse("2026-12-07T01:00:00.000Z");
      const clock = createClock("01950000-0000-7000-8000-000000000088", () => (ms += 1000));

      const usdWalletId = await saveWallet(
        { name: "USD Wallet", currency: "USD", opening_balance_minor: 1000 },
        { db, clock },
      );
      const bankVndWalletId = await saveWallet(
        { name: "Bank VND", currency: "VND", opening_balance_minor: 500_000 },
        { db, clock },
      );

      await saveTransaction(
        {
          wallet_id: seedEntityId("default:wallet:cash"),
          to_wallet_id: null,
          category_id: seedEntityId("default:category:food:coffee"),
          type: "expense",
          amount_minor: 35_000,
          occurred_at: "2026-12-07T02:00:00.000Z",
          occurred_local_date: "2026-12-07",
          note: "+dangerous note",
        },
        { db, clock },
      );

      await saveTransaction(
        {
          wallet_id: usdWalletId,
          to_wallet_id: null,
          category_id: seedEntityId("default:category:salary"),
          type: "income",
          amount_minor: 1250,
          occurred_at: "2026-12-07T03:00:00.000Z",
          occurred_local_date: "2026-12-07",
          note: "Bonus",
        },
        { db, clock },
      );

      await saveTransaction(
        {
          wallet_id: seedEntityId("default:wallet:cash"),
          to_wallet_id: bankVndWalletId,
          category_id: null,
          type: "transfer",
          amount_minor: 50_000,
          occurred_at: "2026-12-07T03:30:00.000Z",
          occurred_local_date: "2026-12-07",
          note: "Chuyển ví",
        },
        { db, clock },
      );

      const doomedId = await saveTransaction(
        {
          wallet_id: seedEntityId("default:wallet:cash"),
          to_wallet_id: null,
          category_id: seedEntityId("default:category:food"),
          type: "expense",
          amount_minor: 99_000,
          occurred_at: "2026-12-07T04:00:00.000Z",
          occurred_local_date: "2026-12-07",
          note: "Deleted row",
        },
        { db, clock },
      );
      await deleteTransaction(doomedId, { db, clock });

      const result = await exportTransactionsCsv(db, new Date("2026-12-07T12:00:00.000Z"));
      expect(result.filename).toBe("expense-tracker-2026-12-07.csv");
      expect(result.rowCount).toBe(3);
      expect(result.csv.startsWith(UTF8_BOM)).toBe(true);
      expect(result.csv).toContain("50000,VND,Tiền mặt,Bank VND,,Chuyển ví");
      expect(result.csv).toContain("12.50,USD,USD Wallet,,Lương,Bonus");
      expect(result.csv).toContain("35000,VND,Tiền mặt,,Cà phê,'+dangerous note");
      expect(result.csv).not.toContain("Deleted row");
    } finally {
      db.close();
    }
  });
});
