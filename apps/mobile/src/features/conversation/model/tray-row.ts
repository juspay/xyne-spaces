/** A row in one of the room's tray cards: the "+" tray, the schedule tray. */
export type TrayRow<Id extends string> = Readonly<{
  id: Id;
  title: string;
  subtitle: string | null;
  disabled: boolean;
}>;
