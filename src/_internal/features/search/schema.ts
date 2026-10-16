import { sql } from 'drizzle-orm'
import { customType, index, integer, jsonb, pgTable, text, timestamp, unique, uuid, vector } from 'drizzle-orm/pg-core'

// RFC 0136 §6 — AI search's own tables, created by `_internal/db/search/` only while the service is
// on (it needs pgvector). Derived data: rebuilt on each server from the app's records, never copied.

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' })

export const EMBEDDING_DIMENSIONS = 1024

export const searchDocuments = pgTable(
  'search_documents',
  {
    id: uuid()
      .default(sql`gen_uuid_v7()`)
      .primaryKey()
      .notNull(),
    collection: text().notNull(),
    docId: text('doc_id').notNull(),
    title: text(),
    url: text(),
    metadata: jsonb().default({}).notNull(),
    contentHash: text('content_hash').notNull(),
    indexedAt: timestamp('indexed_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    unique('search_documents_collection_doc_id_unique').on(table.collection, table.docId),
    index('search_documents_metadata_idx').using('gin', sql`${table.metadata} jsonb_path_ops`),
  ]
)

export const searchChunks = pgTable(
  'search_chunks',
  {
    id: uuid()
      .default(sql`gen_uuid_v7()`)
      .primaryKey()
      .notNull(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => searchDocuments.id, { onDelete: 'cascade' }),
    ordinal: integer().notNull(),
    text: text().notNull(),
    tsv: tsvector().generatedAlwaysAs(sql`to_tsvector('simple', "search_chunks"."text")`),
    embedding: vector({ dimensions: EMBEDDING_DIMENSIONS }).notNull(),
    model: text().notNull(),
  },
  (table) => [
    index('search_chunks_embedding_idx').using('hnsw', table.embedding.op('vector_cosine_ops')),
    index('search_chunks_tsv_idx').using('gin', table.tsv),
    index('search_chunks_document_idx').on(table.documentId),
  ]
)

export type SearchDocumentRow = typeof searchDocuments.$inferSelect
