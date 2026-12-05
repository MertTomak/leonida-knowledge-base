# Evaluation results

Knowledge base: 63 claims, 36 sources. Embedding model: `Xenova/bge-small-en-v1.5` (local, quantized).
Questions: 73 (55 answerable, 18 the knowledge base can't answer), split into dev (37) and test (36).

## Retrieval (answerable questions, all splits)

| Mode | hit@1 | recall@5 | MRR |
|---|---|---|---|
| bm25 | 78.2% | 92.7% | 0.842 |
| vector | 81.8% | 100.0% | 0.895 |
| hybrid | 85.5% | 100.0% | 0.907 |

Test split only:

| Mode | hit@1 | recall@5 | MRR |
|---|---|---|---|
| bm25 | 77.8% | 88.9% | 0.818 |
| vector | 77.8% | 100.0% | 0.870 |
| hybrid | 81.5% | 100.0% | 0.878 |

## Abstention ("no match" instead of a loosely related answer)

The threshold on the best semantic similarity is tuned on dev, then measured on test.

| | threshold | answerable answered | unanswerable refused | balanced accuracy |
|---|---|---|---|---|
| dev (tuning) | 0.65 | 89.3% | 100.0% | 94.6% |
| **test** | 0.65 | 77.8% | 88.9% | **83.3%** |

## Verdict rules

All 63 claims carry exactly the verdict the rules in `src/verdict.ts` compute from their sources.

## Hybrid misses (expected claim not at rank 1)

| Question | Rank | Split |
|---|---|---|
| how do I run on xbox | 5 | test |
| handbrake button | 2 | dev |
| what fps does it run at | 4 | test |
| how many bugs did the update fix | 2 | test |
| is GTA 6 coming to PC | 2 | test |
| how much does GTA 6 cost in Turkey | 4 | test |
| where is the fast and furious car | 5 | dev |
| how to find the UFO | 2 | dev |
