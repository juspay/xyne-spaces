/** Prisma sends ILIKE for insensitive filters and does not escape the wildcards itself. */
export const escapeLike = (text: string) => text.replace(/[\\%_]/g, '\\$&');
/** Prisma filter for one email in any letter case. Prisma sends ILIKE: unescaped, a_b@x.com also matches axb@x.com. */
export const sameEmail = (email: string) => ({ equals: escapeLike(email), mode: 'insensitive' as const });
