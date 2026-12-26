/** The SOS alarms still standing on this phone, newest first and one for each person. */
import { standDownCovers } from '../services/pushNavigation';

export const withAlarm = (alarms, alarm) => [alarm, ...alarms.filter((a) => a.userId !== alarm.userId)];

/** What is left once `from` says they are OK. */
export const afterStandDown = (alarms, from, at) => (
  alarms.filter((a) => !(a.userId === from && standDownCovers(a.at, at)))
);

/** `from` pressed SOS again after that all-clear. */
export const alarmStillStands = (alarms, from, at) => (
  alarms.some((a) => a.userId === from && !standDownCovers(a.at, at))
);
