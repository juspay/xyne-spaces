import { z } from "zod";

// Without this, zod tries `new Function` once, which the pages' script policy (nginx.default.conf) reports as an error.
z.config({ jitless: true });
