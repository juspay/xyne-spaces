/** Thrown when a create-group request references users or roles outside the group's workspace. */
export class UserGroupValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserGroupValidationError';
  }
}
