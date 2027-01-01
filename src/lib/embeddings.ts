// Embedding generation for RECALL
// Uses Ollama for Qwen3-Embedding-0.6B embeddings (issue #107)

const OLLAMA_URL = process.env.OLLAMA_URL || 'http://localhost:11434';
const EMBEDDING_MODEL = process.env.EMBEDDING_MODEL || 'qwen3-embedding:0.6b';
const EMBEDDING_DIMENSIONS = 1024;

export interface EmbeddingResult {
  embedding: number[];
  model: string;
  dimensions: number;
}

/**
 * Generate embedding for text using Ollama on nano
 */
export async function embed(text: string): Promise<EmbeddingResult> {
  // Truncate very long text (Qwen3-Embedding-0.6B has 32K token context;
  // 30K chars ≈ 8K tokens stays well within it).
  const truncated = text.slice(0, 30000);

  const response = await fetch(`${OLLAMA_URL}/api/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: EMBEDDING_MODEL,
      prompt: truncated
    })
  });

  if (!response.ok) {
    throw new Error(`Ollama embedding failed: ${response.status} ${response.statusText}`);
  }

  const data = await response.json() as { embedding: number[] };

  if (!data.embedding || !Array.isArray(data.embedding)) {
    throw new Error('Invalid embedding response from Ollama');
  }

  return {
    embedding: data.embedding,
    model: EMBEDDING_MODEL,
    dimensions: data.embedding.length
  };
}

/**
 * Generate embeddings for multiple texts in batch
 */
export async function embedBatch(texts: string[], onProgress?: (done: number, total: number) => void): Promise<EmbeddingResult[]> {
  const results: EmbeddingResult[] = [];

  for (let i = 0; i < texts.length; i++) {
    try {
      const result = await embed(texts[i]);
      results.push(result);
    } catch (err) {
      console.error(`Failed to embed text ${i}:`, err);
      // Push null embedding on failure
      results.push({
        embedding: [],
        model: EMBEDDING_MODEL,
        dimensions: 0
      });
    }

    if (onProgress) {
      onProgress(i + 1, texts.length);
    }
  }

  return results;
}

/**
 * Convert embedding array to SQLite BLOB format
 */
export function embeddingToBlob(embedding: number[]): Buffer {
  const buffer = Buffer.alloc(embedding.length * 4); // float32 = 4 bytes
  for (let i = 0; i < embedding.length; i++) {
    buffer.writeFloatLE(embedding[i], i * 4);
  }
  return buffer;
}

/**
 * Convert SQLite BLOB back to embedding array.
 * bun:sqlite returns BLOB columns as Uint8Array (not Buffer) — wrap without
 * copying so readFloatLE is available either way.
 */
export function blobToEmbedding(blob: Buffer | Uint8Array): number[] {
  const buf = Buffer.isBuffer(blob)
    ? blob
    : Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength);
  const embedding: number[] = [];
  for (let i = 0; i < buf.length; i += 4) {
    embedding.push(buf.readFloatLE(i));
  }
  return embedding;
}

/**
 * Calculate cosine similarity between two embeddings
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new Error('Embeddings must have same dimensions');
  }

  let dotProduct = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
}

export interface EmbeddingServiceStatus {
  available: boolean;
  model: string;
  /** Where the service is, safe to print. Requests use the configured URL. */
  url: string;
  /** Why the service cannot be used, when it cannot. */
  reason?: string;
}

/** Whether Ollama lists this exact model. Ollama reads a name without a tag as ':latest'. */
export function servesModel(served: string[], model: string): boolean {
  const tagged = (name: string) => (/:[^/]+$/.test(name) ? name : `${name}:latest`);
  return served.some(name => tagged(name) === tagged(model));
}

/** An endpoint without its credentials or query string, which can hold secrets. */
export function printableUrl(url: string): string {
  const parsed = URL.canParse(url) ? new URL(url) : null;
  if (!parsed || parsed.origin === 'null') return 'the configured OLLAMA_URL';
  return `${parsed.origin}${parsed.pathname}`.replace(/\/$/, '');
}

/**
 * Check if Ollama embedding service is available
 */
export async function checkEmbeddingService(): Promise<EmbeddingServiceStatus> {
  const url = printableUrl(OLLAMA_URL);
  const service = { model: EMBEDDING_MODEL, url };
  try {
    const response = await fetch(`${OLLAMA_URL}/api/tags`);
    if (!response.ok) {
      return { ...service, available: false, reason: `Ollama returned HTTP ${response.status} at ${url}` };
    }

    const data = await response.json() as { models?: Array<{ name: string }> };
    const hasModel = servesModel(data.models?.map(m => m.name) ?? [], EMBEDDING_MODEL);
    return hasModel
      ? { ...service, available: true }
      : { ...service, available: false, reason: `Ollama is running at ${url} without ${EMBEDDING_MODEL} — run 'ollama pull ${EMBEDDING_MODEL}'` };
  } catch {
    return { ...service, available: false, reason: `Ollama not reachable at ${url}` };
  }
}

/**
 * Reciprocal Rank Fusion (RRF) for combining search results
 * Formula: score(d) = Σ 1/(k + rank_i(d))
 * k=60 is standard, provides good balance between top and lower ranks
 */
export function reciprocalRankFusion(
  rankedLists: Array<Array<{ id: string; score?: number }>>,
  k: number = 60
): Map<string, number> {
  const fusedScores = new Map<string, number>();

  for (const list of rankedLists) {
    for (let rank = 0; rank < list.length; rank++) {
      const item = list[rank];
      const rrfScore = 1 / (k + rank + 1); // rank is 0-indexed, so +1
      const current = fusedScores.get(item.id) || 0;
      fusedScores.set(item.id, current + rrfScore);
    }
  }

  return fusedScores;
}

export { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL, OLLAMA_URL };
