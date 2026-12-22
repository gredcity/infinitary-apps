import { ResourceSampler, type ResourceSamplerOptions } from "../placed/resourceSampler";

type AggregateOptions = Pick<ResourceSamplerOptions, "memory" | "cpus" | "now" | "wait">;

/** A private request never shares the public sampler's process, disk or scheduling observation. */
export function privateResourceSample(options: AggregateOptions) {
  const sampler = new ResourceSampler(options);
  return sampler.read(undefined, { fseventsd: false }).finally(() => sampler.dispose());
}
