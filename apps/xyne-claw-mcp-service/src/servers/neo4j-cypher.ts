const WRITE_WORD_RE = /\b(CREATE|INSERT|MERGE|DELETE|SET|REMOVE|DROP|FOREACH|ALTER|RENAME|GRANT|DENY|REVOKE|LOAD\b[^]*\bCSV)\b/i;

/**
 * Why a query can't run as a read, or null. The whole text is searched, comments and quoted text
 * included: telling those apart here could differ from how Neo4j does it. Neo4j also reads
 * \uXXXX as the character it names, so a word can be spelled with it.
 */
export function readRefusal(cypher: string): string | null {
  if (/\\u/i.test(cypher)) return "\\u escapes are not allowed in a read query. Pass the text in `params`.";
  const word = cypher.match(WRITE_WORD_RE)?.[0].split(/\W/)[0];
  if (!word) return null;
  return `A read query can't contain ${word.toUpperCase()}. If it is only text or a name, pass the text in \`params\`, ` +
    "or use n[$name] for a property. To change data, use write_neo4j_cypher (if the connector allows writes).";
}
