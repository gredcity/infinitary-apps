import { describe, expect, it } from "vitest";
import { integrationKeys } from "../../../tests/helpers/integrationKeys";
import { httpSecretBroker } from "./httpBroker";
import { signInOwnerSchema } from "./signInOwner";

// Intent: restoring an integration's saved references must not transfer another
// service's sign-in consent (docs/secrets.md, "App sign-ins"). No network transport.
describe("automatic sign-in ownership", () => {
  it.each([...signInOwnerSchema.options, "unknown-sign-in"])(
    "checks %s after restart for every single reference and ordered pair",
    async (id) => {
      const secrets = integrationKeys({ answer: undefined });
      const records = [];
      for (const consumer of [...signInOwnerSchema.options, undefined]) {
        const ref = await secrets.keys.keepHidden({
          consumer,
          label: "Calendar sign-in",
          value: Buffer.from(`invented-${consumer}-credential`),
        });
        if (!ref) throw new Error("Missing synthetic credential");
        records.push({ ref, consumer });
      }
      const keys = secrets.restart();
      const sent: string[][] = [];
      let intent = 0;
      keys.registerBroker(
        httpSecretBroker({
          id,
          label: "Calendar sign-in",
          signIn: true,
          resolve(input) {
            if (!Array.isArray(input) || !input.every((ref) => typeof ref === "string")) return;
            return {
              url: "https://sign-in.invalid/token",
              method: "POST",
              credentials: Object.fromEntries(
                input.map((ref, i) => [
                  i,
                  {
                    ref,
                    delivery: { kind: "form", name: i ? "client_secret" : "refresh_token" },
                  },
                ]),
              ),
              operation: "Renew the sign-in",
              read: false,
              result: "Access token",
            };
          },
          async send(_url, init) {
            sent.push([...new URLSearchParams(String(init.body)).values()]);
            return new Response();
          },
        }),
      );
      for (const first of records) {
        for (const second of [undefined, ...records]) {
          const selected = second ? [first, second] : [first];
          const input = selected.map(({ ref }) => ref);
          const request = { id: `renew-${++intent}`, broker: id, input, reason: "Renew sign-in" };
          const owners = selected.map(({ consumer }) => consumer);
          if (owners.every((owner) => owner === id)) {
            expect((await keys.use(request)).state).toBe("completed");
            expect(sent.splice(0)).toEqual([owners.map((owner) => `invented-${owner}-credential`)]);
          } else {
            expect((await keys.broker(request)).state, `${id}: ${owners.join(", ")}`).toBe(
              "unavailable",
            );
            expect(sent).toHaveLength(0);
          }
        }
      }
      expect(secrets.cards).toHaveLength(0);
      expect(secrets.confirms()).toBe(0);
    },
  );

  it("prevents a replacement from claiming another service's or an earlier unowned entry", async () => {
    const secrets = integrationKeys();
    const label = "Calendar sign-in";
    for (const consumer of ["google-sign-in", undefined] as const) {
      const ref = await secrets.keys.keepHidden({
        label,
        consumer,
        value: Buffer.from("invented-refresh"),
      });
      if (!ref) throw new Error("Missing synthetic credential");
      const before = await secrets.entries();
      const value = Buffer.from("invented-replacement");
      expect(
        await secrets.keys.keepHidden({
          ref,
          label,
          value,
          consumer: "tailscale-inventory-client",
        }),
      ).toBeUndefined();
      expect(value.every((byte) => byte === 0)).toBe(true);
      expect(await secrets.entries()).toEqual(before);
    }
  });
});
