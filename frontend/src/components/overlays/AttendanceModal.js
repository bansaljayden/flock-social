/** App.js is 515,117 of the 605,663 raw bytes in that chunk; this sheet is 6,706 of them. */
import React from 'react';
import { submitAttendance, getUserStats, userMessage } from '../../services/api';
import Icons from '../ui/Icons';
import { initialOf } from '../../lib/initialOf';

const AttendanceModal = ({
  DialogBehavior,
  colors,
  attendanceMembers,
  attendanceChecks,
  setAttendanceChecks,
  attendanceSubmitting,
  setAttendanceSubmitting,
  attendanceFlockId,
  setShowAttendanceModal,
  setFlocks,
  setReliabilityScore,
  readReliability,
  showToast,
}) => {
  // Skipped while saving, this sheet is gone, and the next plan's is not its to close.
  const open = React.useRef(true);
  React.useEffect(() => { open.current = true; return () => { open.current = false; }; }, []);
  return (
        <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(8px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 60, padding: '16px' }}>
            <DialogBehavior onClose={() => setShowAttendanceModal(false)} label="Who showed up" />
          <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl)', padding: '24px', width: '100%', maxWidth: '340px', maxHeight: '80vh', overflow: 'auto' }}>
            <h2 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: 'var(--text-primary)', margin: '0 0 16px', textAlign: 'center' }}>Who showed up?</h2>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '20px' }}>
              {attendanceMembers.map(m => (
                <button className="hit44" key={m.id} aria-pressed={!!attendanceChecks[m.id]} onClick={() => setAttendanceChecks(prev => ({ ...prev, [m.id]: !prev[m.id] }))}
                  style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '12px', borderRadius: 'var(--r-md)', border: `1.5px solid ${attendanceChecks[m.id] ? 'rgba(45,90,135,0.45)' : 'var(--border-default)'}`, background: attendanceChecks[m.id] ? 'rgba(45,90,135,0.08)' : 'var(--bg-card-solid)', cursor: 'pointer', width: '100%', textAlign: 'left' }}>
                  <div style={{ width: '36px', height: '36px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--face-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-primary)', fontSize: 'var(--t-body)', fontWeight: '600', flexShrink: 0 }}>
                    {initialOf(m.name)}
                  </div>
                  <span style={{ flex: 1, fontSize: 'var(--t-body)', fontWeight: '600', color: 'var(--text-primary)' }}>{m.name}</span>
                  <div style={{ width: '24px', height: '24px', borderRadius: 'var(--r-pill)', border: `2px solid ${attendanceChecks[m.id] ? colors.steel : 'var(--border-default)'}`, background: attendanceChecks[m.id] ? colors.steel : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    {attendanceChecks[m.id] && Icons.check('#fff', 14)}
                  </div>
                </button>
              ))}
            </div>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button disabled={attendanceSubmitting} onClick={async () => {
                setAttendanceSubmitting(true);
                try {
                  const saved = await submitAttendance(attendanceFlockId, attendanceMembers.map(m => ({ userId: m.id, attended: !!attendanceChecks[m.id] })));
                  const missed = Array.isArray(saved?.unrecorded) ? saved.unrecorded.map(String) : [];
                  const missedNames = attendanceMembers
                    .filter(m => missed.includes(String(m.id)))
                    .map(m => m.name)
                    .filter(Boolean);
                  // "A and B and C" is not a sentence anybody writes. Commas
                  // until the last name, which takes the and.
                  const namesRead = missedNames.length > 2
                    ? `${missedNames.slice(0, -1).join(', ')} and ${missedNames[missedNames.length - 1]}`
                    : missedNames.join(' and ');
                  showToast(missedNames.length
                    ? `Saved. ${namesRead} left the flock, so there was nothing to mark for them.`
                    : 'Attendance recorded');
                  // Write the answer into the roster this screen already holds.
                  setFlocks(prev => prev.map(f => (f.id !== attendanceFlockId ? f : {
                    ...f,
                    members: Array.isArray(f.members) ? f.members.map(m => (
                      (m && typeof m === 'object' && m.id in attendanceChecks && !missed.includes(String(m.id)))
                        ? { ...m, attendance: attendanceChecks[m.id] ? 'attended' : 'no_show' }
                        : m
                    )) : f.members,
                  })));
                  getUserStats().then(d => setReliabilityScore(readReliability(d.reliabilityScore))).catch(() => {});
                  // Only a saved list closes the sheet.
                  if (open.current) setShowAttendanceModal(false);
                } catch (err) { showToast(userMessage(err, "That didn't save. Try again."), 'error'); }
                finally { setAttendanceSubmitting(false); }
              }} className="hit44 glass-btn glass-primary" style={{ flex: 1, padding: '13px', borderRadius: 'var(--r-md)', border: 'none', color: '#fff', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer', opacity: attendanceSubmitting ? 0.6 : 1 }}>
                {attendanceSubmitting ? 'Saving...' : 'Confirm'}
              </button>
              <button className="hit44 glass-btn glass-secondary" onClick={() => setShowAttendanceModal(false)} style={{ padding: '13px 18px', borderRadius: 'var(--r-md)', border: '1.5px solid var(--border-default)', background: 'var(--bg-card-solid)', color: 'var(--text-secondary)', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer' }}>Skip</button>
            </div>
          </div>
        </div>
  );
};

export default AttendanceModal;
