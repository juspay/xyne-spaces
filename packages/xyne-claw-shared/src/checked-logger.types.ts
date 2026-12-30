import { type CheckedLogger, id } from "./checked-logger.js";

/** Which calls compile; `tsc` reads this file, nothing runs it. */
export function checkedCalls(log: CheckedLogger, words: string, count: number, either: "a" | "b", anything: any): void {
  log.info("a fixed text");
  log.info(`a fixed text`);
  log.info(count > 1 ? "many" : "one");
  log.info(either);
  log.info("a fixed text", { words, count, slug: id(words) });
  log.info`a ${words} of ${count} for ${id(words)}`;
  log.child({ slug: id(words) }).info`a ${words}`;
  // @ts-expect-error a string
  log.info(words);
  // @ts-expect-error a template string with a text
  log.info(`a ${words}`);
  // @ts-expect-error a template string with a number
  log.info(`a ${count}`);
  // @ts-expect-error a template string with fields
  log.info(`a ${words}`, { count });
  // @ts-expect-error a sum
  log.info("a " + words);
  // @ts-expect-error one of two is not fixed
  log.info(count > 1 ? "many" : words);
  // @ts-expect-error a value of any type
  log.info(anything);
  // @ts-expect-error a text as the second argument
  log.info("a fixed text", words);
  // @ts-expect-error an error as the second argument: a field, or a value in the line
  log.info("a fixed text", new Error());
  // @ts-expect-error a third argument
  log.info("a fixed text", { count }, count);
}
