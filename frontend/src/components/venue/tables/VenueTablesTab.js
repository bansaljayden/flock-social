/** Each is undefined, drawn as a skeleton, until the visit's first read answers. */
import React from 'react';
import TablesBoard from './TablesBoard';
import TablesByHour from './TablesByHour';
import TablesCameraLooks from './TablesCameraLooks';
import TablesIncoming from './TablesIncoming';
import TablesTurnTimes from './TablesTurnTimes';
import TablesWaits from './TablesWaits';
import useTablesClock from './useTablesClock';
import { tablesFrom } from '../../../lib/venueTables';

export default function VenueTablesTab({ data, hours, waits, incoming, stats, cameraLooks, colors, wellPx, timeZone }) {
  const live = tablesFrom(data).length > 0;
  const pending = data === undefined;
  const now = useTablesClock(live);
  return (
    <>
      <TablesBoard data={data} colors={colors} now={now} timeZone={timeZone} />
      {(live || pending) && <TablesWaits waits={pending ? undefined : waits} colors={colors} now={now} />}
      {live && <TablesIncoming incoming={incoming} colors={colors} now={now} timeZone={timeZone} />}
      <TablesByHour hours={hours} colors={colors} wellPx={wellPx} timeZone={timeZone} />
      {(live || pending) && <TablesTurnTimes stats={pending ? undefined : stats} colors={colors} />}
      {(live || pending) && <TablesCameraLooks looks={pending ? undefined : cameraLooks} colors={colors} timeZone={timeZone} />}
    </>
  );
}
