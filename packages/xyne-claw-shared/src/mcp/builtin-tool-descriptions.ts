/** Descriptions shared by the built-in stdio servers and the tool catalog. */
export const BUILTIN_TOOL_DESCRIPTIONS = {
  "jenkins": {
    jenkins_check_connection: "Verify the configured Jenkins credentials and base URL work end-to-end. " +
      "Used as the connection health check; also callable to confirm connectivity.",
    jenkins_trigger_build: "Trigger a Jenkins build for a specific branch. Optionally pass build parameters.",
    jenkins_get_build_status: "Get build status and pipeline stages. Use without buildNumber to get the latest build. " +
      "Returns result, stages, and duration.",
    jenkins_list_builds: "List recent builds for a branch. Shows build number, status, and timestamp.",
    jenkins_get_build_logs: "Get console logs for a build. Use to investigate failures. " +
      "Returns the last 500 lines if logs are very long. Specify stageName for stage-specific logs.",
  },
  "neo4j-http": {
    get_neo4j_schema: "List the database schema: node labels with their property names/types and relationship types with their property names/types. Call this first to discover what's in the graph before writing cypher.",
    read_neo4j_cypher: "Run a READ-ONLY cypher query against Neo4j and return the rows. Use parameters (the `params` object) instead of string-concatenating values. A query containing a write word (CREATE/MERGE/DELETE/SET/REMOVE/…) anywhere, even in quotes or a comment, is refused — use write_neo4j_cypher for writes.",
    write_neo4j_cypher: "Run a WRITE cypher query (CREATE/MERGE/DELETE/SET/…) against Neo4j and return update counters. Disabled when the connector is configured read-only.",
  },
  "rapidapi-linkedin": {
    linkedin_get_profile: "Get a LinkedIn person profile by their LinkedIn profile URL",
    linkedin_get_company: "Get a LinkedIn company profile by the company LinkedIn URL",
    linkedin_search_employees: "Search for employees at a company on LinkedIn by company name",
    linkedin_get_profile_posts: "Get recent posts published by a LinkedIn person",
    linkedin_search_people: "Search for people on LinkedIn by keyword and optional location",
    linkedin_get_profile_connections: "Get connections or followers of a LinkedIn profile",
    linkedin_search_employees_advanced: "Advanced employee search using POST body filters: company IDs, title keywords, functions, geo codes, exclusions, past companies, freetext keywords, and result limit. May return an async request_id — poll with linkedin_check_search_status then retrieve with linkedin_get_search_results.",
    linkedin_big_search_employee: "Large-scale async employee search using POST body filters (company IDs, title keywords, etc.). Always returns a request_id — poll with linkedin_check_search_status then retrieve pages with linkedin_get_search_results.",
    linkedin_search_by_sales_nav_url: "Search LinkedIn employees using a Sales Navigator search URL. Returns a request_id — poll with linkedin_check_search_status then retrieve pages with linkedin_get_search_results.",
    linkedin_check_search_status: "Check the status of an async LinkedIn search request. Returns status (e.g. 'completed', 'processing') and total result count once done.",
    linkedin_get_search_results: "Retrieve a page of results from a completed async LinkedIn search. Call linkedin_check_search_status first to confirm the search is done.",
  },
  "reddit": {
    search_reddit: "Search Reddit posts (public, read-only). Optionally restrict to a subreddit.",
    get_subreddit_posts: "Browse a subreddit's posts by sort order (public, read-only).",
  },
  "twitter": {
    search_tweets: "Search recent tweets (last 7 days) matching a query.",
  },
  "x-news": {
    get_user_tweets: "Get a specific X/Twitter account's recent posts by handle (read-only). Use for curated AI-news accounts. " +
      "Returns text, url, time and engagement counts.",
    search_tweets: "Search recent public X/Twitter posts matching a query (read-only).",
  },
} as const;
