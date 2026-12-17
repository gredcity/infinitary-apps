import { secretConsumerSchema } from "@shared/secrets";
import { z } from "zod";

/** The registered broker ID sealed with a hidden sign-in. Integration IDs stay private:
 * only the other services need a consumer in the Settings view to locate their controls. */
export const signInOwnerSchema = z.enum([
  ...secretConsumerSchema.options,
  "google-sign-in",
  "mcp-sign-in",
  "tailscale-inventory-client",
]);
export type SignInOwner = z.infer<typeof signInOwnerSchema>;
