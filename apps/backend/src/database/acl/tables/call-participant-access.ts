import { Prisma } from '@prisma/client'
import { CallStatus, InvitationResponse } from '@xyne/shared'

/**
 * Calls the user reaches through their participant row. Same rule as participantRowWithCallAccess
 * in the Zero ACL: a row for someone removed, waiting or turned down counts only while the call runs.
 */
export function callsByParticipation(userId: string): Prisma.CallWhereInput[] {
  return [
    {
      participants: {
        some: {
          userId,
          removedBy: null,
          OR: [
            { response: null },
            {
              response: {
                notIn: [InvitationResponse.REQUESTED, InvitationResponse.REJECTED, InvitationResponse.DECLINED],
              },
            },
            { response: InvitationResponse.DECLINED, invitedBy: { not: userId } },
          ],
        },
      },
    },
    { status: CallStatus.ACTIVE, participants: { some: { userId } } },
  ]
}
