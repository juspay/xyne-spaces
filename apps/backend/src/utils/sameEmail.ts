/** Prisma filter for one email in any letter case. Prisma sends ILIKE: unescaped, a_b@x.com also matches axb@x.com. */
export const sameEmail = (email: string) => ({ equals: email.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' as const });
