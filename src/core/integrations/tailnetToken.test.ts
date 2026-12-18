import { expect, it } from "vitest";
import { TailnetAuthorization } from "./tailnetAuthorization";
import { parseTailnetToken } from "./tailnetToken";

it("SCR-50 refuses ambiguous token security fields in either order", async () => {
  const base =
    '"access_token":"valid","token_type":"Bearer","expires_in":3600,"scope":"devices:core:read"';
  const duplicates = [
    '"access_token":""',
    '"token_type":"Basic"',
    '"expires_in":0',
    '"scope":"devices:write"',
  ];
  expect(parseTailnetToken(`{${base}}`, 0)).toEqual({ value: "valid", expires: 3_600_000 });
  for (const field of duplicates) {
    expect(parseTailnetToken(`{${field},${base}}`, 0)).toBeNull();
    expect(parseTailnetToken(`{${base},${field}}`, 0)).toBeNull();
    for (const body of [`{${field},${base}}`, `{${base},${field}}`]) {
      let lists = 0;
      const owner = new TailnetAuthorization(
        {
          exchange: async () => ({ status: 200, redirected: false, body }),
          list: async () => {
            lists++;
            return { status: 200, redirected: false, body: '{"devices":[]}' };
          },
        },
        () => 0,
      );
      expect((await owner.optIn("example.ts.net", "synthetic-reference")).kind).not.toBe("success");
      expect(lists).toBe(0);
    }
  }
});
