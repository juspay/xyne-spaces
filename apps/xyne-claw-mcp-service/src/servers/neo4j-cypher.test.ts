import { expect, it } from "vitest";
import { readRefusal } from "./neo4j-cypher.js";

it.each([
  "MATCH (n:Person) WHERE n.createdAt > $since RETURN n LIMIT 5",
  "MATCH (a)-[:CREATED_BY]->(b) RETURN a.offset, b",
  "CALL db.schema.nodeTypeProperties() YIELD nodeLabels RETURN nodeLabels",
  "RETURN 'https://example.com' AS url // a note",
])("runs as a read: %s", (query) => expect(readRefusal(query)).toBeNull());

it.each([
  "MATCH (n) DETACH DELETE n",
  "match (n) set n.x = 1",
  "RETURN 'https://example.com' AS url MATCH (n) DELETE n",
  "RETURN '/*' AS a MATCH (n) DELETE n RETURN '*/' AS b",
  "MATCH (n) CALL { WITH n MERGE (:Copy) } RETURN n",
  "INSERT (:Person)",
  "LOAD /* a */ CSV FROM $url AS row RETURN row",
  "MATCH (n) \\u0044ELETE n",
])("does not run as a read: %s", (query) => expect(readRefusal(query)).not.toBeNull());
