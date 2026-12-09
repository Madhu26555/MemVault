export interface D1Meta {
  changes?: number;
  last_row_id?: number;
}

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: D1Meta;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}

export interface Env {
  DB: D1Database;
  OWNER_SECRET?: string;
  CLAUDE_TOKEN?: string;
  CHATGPT_TOKEN?: string;
  GEMINI_TOKEN?: string;
  ALLOWED_ORIGINS?: string;
}

export type ModelId = 'claude' | 'chatgpt' | 'gemini';
export type AuthIdentity = ModelId | 'owner';
