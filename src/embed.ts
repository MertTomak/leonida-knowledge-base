// Local embeddings: BAAI bge-small-en-v1.5 (quantized ONNX, ~33 MB), run on the CPU with transformers.js.
// The model is downloaded from Hugging Face once and cached in .cache/models. No API key, no cost.
import { pipeline, env, type FeatureExtractionPipeline } from "@huggingface/transformers";
import { join } from "node:path";
import { ROOT } from "./data.ts";

export const MODEL = "Xenova/bge-small-en-v1.5";
// bge models expect this instruction in front of search queries (not in front of documents)
const QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";

env.cacheDir = join(ROOT, ".cache", "models");

let extractor: Promise<FeatureExtractionPipeline> | undefined;
const getExtractor = () => (extractor ??= pipeline("feature-extraction", MODEL, { dtype: "q8" }) as Promise<FeatureExtractionPipeline>);

async function embed(texts: string[]): Promise<Float32Array[]> {
  const f = await getExtractor();
  const out: Float32Array[] = [];
  for (let i = 0; i < texts.length; i += 32) {
    const t = await f(texts.slice(i, i + 32), { pooling: "cls", normalize: true });
    const [n, d] = t.dims as [number, number];
    const data = t.data as Float32Array;
    for (let j = 0; j < n; j++) out.push(data.slice(j * d, (j + 1) * d));
  }
  return out;
}

export const embedDocuments = (texts: string[]) => embed(texts);
export const embedQuery = async (q: string) => (await embed([QUERY_PREFIX + q]))[0];
