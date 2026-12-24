import React, { useLayoutEffect, useRef } from 'react';
import { filterWord, venueMatchesCategory } from '../lib/venueCategory';
import Icons from './ui/Icons';
import { GoogleMapsMark } from './ui/GoogleCredit';
import { crowdLabelFor } from '../lib/crowd';
import { onVenuePhotoError } from '../lib/venuePhoto';
// Miles or kilometres by the device's region (lib/distance.js).
import { formatDistance } from '../lib/distance';
import { useTableSummaries } from '../lib/tableSummaries';
import { searchRetryHelps } from '../lib/searchRetry';
import TableAvailability from './venue/TableAvailability';

export default function SearchResultsOverlay({
  // Module-level helpers and components that live in App.js and are shared with
  // surfaces that are not this one, so they stay there and come in here.
  DialogBehavior,
  EmptyMark,
  ListSkeleton,
  crowdColorFor,
  crowdInkFor,
  ownerReportShown,
  // Everything else is declared in FlockAppInner and stays declared there.
  allVenues,
  budgetFilteredVenues,
  category,
  colors,
  commitVenueSearch,
  crowdPredictions,
  handleVenueQueryChange,
  keepListUnderSheet,
  openVenueDetail,
  searchResultsInputRef,
  searchResultsSort,
  setSearchResultsSort,
  setShowSearchDropdown,
  setShowSearchResults,
  setVenueQuery,
  setVenueResults,
  // The party the table lines are written for (App.js's tableParty): the
  // flock a venue is being picked for, else two.
  tableParty,
  takeListScroll,
  userLocation,
  venueLoadError,
  venueQuery,
  SearchInputLocal,
  venueSearching,
}) {
            // One ask for every listed place; most answer nothing and draw
            // nothing. A hook, so it sits above the first line of the body.
            const tableSummaries = useTableSummaries(budgetFilteredVenues.map((v) => v.place_id), tableParty);
            const listRef = useRef(null);
            const calcDist = (vLoc) => {
              if (!userLocation || !vLoc) return null;
              const dLat = (vLoc.latitude - userLocation.lat) * Math.PI / 180;
              const dLng = (vLoc.longitude - userLocation.lng) * Math.PI / 180;
              const a = Math.sin(dLat/2)**2 + Math.cos(userLocation.lat*Math.PI/180)*Math.cos(vLoc.latitude*Math.PI/180)*Math.sin(dLng/2)**2;
              return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
            };

            // What the pins show: the category filter lived only inside the
            // map, so with "Sports" on this still listed every venue.
            const filterOn = !!category && category !== 'All';
            const filtered = filterOn ? budgetFilteredVenues.filter((v) => venueMatchesCategory(v, category)) : budgetFilteredVenues;
            const sorted = [...filtered].sort((a, b) => {
              if (searchResultsSort === 'rating') return (b.stars || 0) - (a.stars || 0);
              if (searchResultsSort === 'distance') {
                const dA = calcDist(a.location);
                const dB = calcDist(b.location);
                if (dA == null && dB == null) return 0;
                if (dA == null) return 1;
                if (dB == null) return -1;
                return dA - dB;
              }
              // 'recommended' - AI interest matching (coming soon), using weighted score for now
              // No crowd score yet ranks neutral rather than as a mid-busy venue.
              const scoreA = (a.stars || 0) * 20 - (typeof a.crowd === 'number' ? a.crowd : 50) + (a.topRated ? 30 : 0);
              const scoreB = (b.stars || 0) * 20 - (typeof b.crowd === 'number' ? b.crowd : 50) + (b.topRated ? 30 : 0);
              return scoreB - scoreA;
            });
            // Every venue at 4.5 stars or more carried the chip, so in a city search all
            // three cards on screen wore it and it said nothing.
            const topRatedIds = new Set(
              [...sorted].filter((v) => v.topRated && v.stars)
                .sort((a, b) => (b.stars || 0) - (a.stars || 0))
                .slice(0, 2)
                .map((v) => v.place_id || v.id)
            );

            // Back from a place's sheet, the list opens where it was left once its results are in,
            // if they are still the places it was left with, in any order (opening one can re-rank it).
            const listPlaces = filtered.map((v) => v.place_id || v.id).sort().join('|');
            useLayoutEffect(() => {
              if (venueSearching) return;
              const top = takeListScroll ? takeListScroll(listPlaces) : 0;
              if (top && listRef.current) listRef.current.scrollTop = top;
            }, [takeListScroll, venueSearching, listPlaces]);

            return (
              <div style={{ position: 'absolute', inset: 0, zIndex: 100, display: 'flex', flexDirection: 'column', backgroundColor: 'var(--bg-primary)' }}>
                <DialogBehavior modal={false} onClose={() => setShowSearchResults(false)} />
                {/* Search bar header */}
                <div style={{ backgroundColor: 'var(--bg-card-solid)', flexShrink: 0, boxShadow: '0 2px 12px rgba(0,0,0,0.06)' }}>
                  <div style={{ padding: '10px 12px', display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <div style={{ flex: 1, position: 'relative' }}>
                      <SearchInputLocal aria-label="Search venues"
                        inputRef={searchResultsInputRef}
                        type="text"
                        initialValue={venueQuery}
                        onCommit={handleVenueQueryChange}
                        placeholder="Search places"
                        /* A field they can tap is a field they can still search with. */
                        style={{ width: '100%', padding: '12px 40px 12px 38px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-tertiary)', color: 'var(--text-primary)', border: `2px solid ${venueQuery ? colors.navy : colors.borderDefault}`, fontSize: 'var(--t-label)', outline: 'none', boxSizing: 'border-box', transition: 'opacity 0.2s ease', fontWeight: '500' }}
                        autoComplete="off"
                      />
                      <span style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }}>{Icons.search(venueQuery ? colors.navy : colors.textTertiary, 16)}</span>
                      {venueQuery && (
                        <button aria-label="Clear search" className="hit44" onClick={() => { setShowSearchResults(false); setVenueQuery(''); setVenueResults([]); setShowSearchDropdown(false); }} style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', padding: '2px' }}>{Icons.x(colors.textTertiary, 16)}</button>
                      )}
                    </div>
                  </div>

                  {/* Back to map + count + sort. */}
                  <div style={{ padding: '0 12px 10px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
                    <button className="hit44" onClick={() => setShowSearchResults(false)} style={{ display: 'flex', alignItems: 'center', gap: '4px', background: 'none', border: 'none', cursor: 'pointer', padding: '4px 0', flexShrink: 0 }}>
                      {Icons.arrowLeft(colors.navy, 14)}
                      <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy }}>Map</span>
                    </button>
                    <div style={{ width: '1px', height: '16px', backgroundColor: 'var(--pill-bg)', flexShrink: 0 }} />
                    <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-tertiary)', flexShrink: 0 }}>{sorted.length} result{sorted.length !== 1 ? 's' : ''}</span>
                    <div style={{ flex: 1 }} />
                    <div style={{ display: 'flex', gap: '4px', flexShrink: 0 }}>
                      {[
                        { id: 'rating', label: 'Best Rated' },
                        { id: 'recommended', label: 'Recommended' },
                        { id: 'distance', label: 'Closest' },
                      ].map(s => (
                        <button className="hit44" key={s.id} onClick={() => setSearchResultsSort(s.id)} style={{ padding: '5px 10px', borderRadius: 'var(--r-sm)', border: 'none', backgroundColor: searchResultsSort === s.id ? colors.navyBg : 'var(--bg-hover)', color: searchResultsSort === s.id ? 'white' : 'var(--text-secondary)', fontSize: 'var(--t-meta)', fontWeight: '600', whiteSpace: 'nowrap', flexShrink: 0, cursor: 'pointer', transition: 'background-color 0.15s ease' }}>
                          {s.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Results list */}
                <div ref={listRef} style={{ flex: 1, overflowY: 'auto', padding: '4px 12px 80px' }}>
                  {/* Skeleton cards while searching, matching the real card layout */}
                  {venueSearching && <ListSkeleton count={4} thumb={72} thumbRadius="var(--r-sm)" label="Searching venues" />}
                  {/* Every card below is Google Maps data off a Google map, so
                      the list carries Google's attribution at its top. The
                      photos go uncredited here as thumbnails: each card opens
                      the venue sheet, which credits its photo in full. */}
                  {!venueSearching && sorted.length > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '2px 2px 8px' }}>
                      <GoogleMapsMark />
                    </div>
                  )}
                  {!venueSearching && sorted.length === 0 ? (
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: '24px 20px 40px' }}>
                      <EmptyMark name="crowd" />
                      {/* Same split as the dropdown: a search that failed must
                          not be reported as a search that found nothing. */}
                      <h3 style={{ fontFamily: 'var(--font-display)', fontSize: 'var(--t-title)', fontWeight: '600', color: 'var(--text-primary)', margin: '12px 0 0', letterSpacing: '-0.005em' }}>{venueLoadError ? 'Search is not answering' : 'No venues found'}</h3>
                      <p style={{ fontSize: 'var(--t-body)', color: 'var(--text-secondary)', margin: '6px 0 0', maxWidth: '280px' }}>{venueLoadError || (allVenues.length > 0 && budgetFilteredVenues.length === 0 ? (allVenues.length === 1 ? "The one spot here is above your group's budget, so it does not show. The search worked." : `All ${allVenues.length} spots here are above your group's budget, so none show. The search worked.`) : (filterOn && budgetFilteredVenues.length > 0 ? `No ${filterWord(category)} spots here. Pick another filter.` : 'Try a different search or location.'))}</p>
                      {searchRetryHelps(venueLoadError) && venueQuery.trim().length >= 2 && (
                        <button className="hit44" onClick={commitVenueSearch} style={{ marginTop: '14px', minHeight: '44px', padding: '8px 14px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', background: 'transparent', color: 'var(--text-primary)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>Try again</button>
                      )}
                    </div>
                  ) : !venueSearching && sorted.map((venue) => {
                    const dist = calcDist(venue.location);
                    const prediction = crowdPredictions[venue.place_id];
                    const crowdScore = prediction ? prediction.score : venue.crowd;
                    const crowdColor = crowdColorFor(crowdScore) || 'var(--border-mid)';
                    const crowdInk = crowdInkFor(crowdScore, colors) || 'var(--text-secondary)';
                    const crowdLabel = prediction ? prediction.label : crowdLabelFor(crowdScore);
                    // Google's answer for right now, from this search: a closed place gets that
                    // said, not a crowd guess for a room nobody can walk into.
                    const closedNow = venue.opening_hours?.openNow === false;
                    // The detail card for the same venue, one tap away, renders the
                    // server's real forecast, so the two disagreed about one venue inches
                    // apart in the flow.

                    return (
                      <button className="hit44"
                        key={venue.place_id || venue.id}
                        onClick={() => {
                          if (keepListUnderSheet) keepListUnderSheet(listRef.current ? listRef.current.scrollTop : 0, listPlaces);
                          setShowSearchResults(false);
                          if (window.__flockPanToVenue) window.__flockPanToVenue(venue.place_id || venue);
                          openVenueDetail(venue.place_id, { name: venue.name, formatted_address: venue.addr, place_id: venue.place_id, rating: venue.stars, price_level: venue.price ? venue.price.length : null, photo_url: venue.photo_url, photo_attribution: venue.photo_attribution || null });
                        }}
                        style={{ width: '100%', textAlign: 'left', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-lg)', border: `1px solid var(--border-default)`, padding: 0, marginBottom: '10px', cursor: 'pointer', overflow: 'hidden', boxShadow: '0 2px 10px rgba(0,0,0,0.04)', transition: 'opacity 0.2s' }}
                      >
                        {/* Photo + overlay info */}
                        <div style={{ position: 'relative', height: venue.photo_url ? '120px' : '0' }}>
                          {venue.photo_url && (
                            <>
                              <img src={venue.photo_url} alt="" style={{ width: '100%', height: '120px', objectFit: 'cover', display: 'block' }} onError={onVenuePhotoError} />
                              <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(transparent 40%, rgba(0,0,0,0.6) 100%)' }} />
                              {topRatedIds.has(venue.place_id || venue.id) && (
                                <div style={{ position: 'absolute', top: '8px', left: '8px', padding: '3px 8px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--accent-amber-plate)', display: 'flex', alignItems: 'center', gap: '3px' }}>
                                  {Icons.flame('var(--accent-amber-text)', 12)}
                                  <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--accent-amber-text)' }}>Top rated</span>
                                </div>
                              )}
                              {crowdScore != null && !closedNow && (
                              /* The chat module's CrowdDial already settled this exact
                                 question and says so in its own header, so this follows
                                 it rather than inventing a second answer. */
                              <div
                                role="img"
                                aria-label={ownerReportShown(prediction)
                                  ? `${prediction?.ownerReport?.noun || 'venue'} says ${crowdScore} out of 100${crowdLabelFor(crowdScore) ? `, ${crowdLabelFor(crowdScore)}` : ''}`
                                  : `Crowd level ${crowdScore} out of 100${crowdLabelFor(crowdScore) ? `, ${crowdLabelFor(crowdScore)}` : ''}`}
                                style={{ position: 'absolute', top: '8px', right: '8px', padding: '4px 8px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--bg-card-solid)', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: crowdInk }}>{ownerReportShown(prediction) ? `${prediction?.ownerReport?.noun || 'venue'} says ${crowdScore}` : `${crowdScore}`}</span>
                              </div>
                              )}
                            </>
                          )}
                        </div>

                        {/* Content */}
                        <div style={{ padding: '12px 14px' }}>
                          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px', marginBottom: '6px' }}>
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <h3 style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: colors.navy, margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{venue.name}</h3>
                              <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: '2px 0 0', fontWeight: '500' }}>{venue.type}{venue.price ? ` · ${venue.price}` : ''}</p>
                              {/* The table line, under the name, for a venue
                                  whose Flux sensor answered. */}
                              {tableSummaries[venue.place_id] && (
                                <TableAvailability summary={tableSummaries[venue.place_id]} party={tableParty} compact style={{ marginTop: '2px' }} />
                              )}
                            </div>
                            {venue.stars && (
                              <div style={{ display: 'flex', alignItems: 'center', gap: '3px', padding: '3px 8px', borderRadius: 'var(--r-sm)', backgroundColor: '#FEF3C7', flexShrink: 0 }}>
                                {Icons.starFilled('#F59E0B', 12)}
                                <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: '#92400E' }}>{venue.stars}</span>
                              </div>
                            )}
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' }}>
                            {dist != null && (
                              <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.steel, display: 'flex', alignItems: 'center', gap: '3px' }}>
                                {Icons.mapPin(colors.steel, 12)} {formatDistance(dist)}
                              </span>
                            )}
                            {closedNow && (
                              <span style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: 'var(--text-secondary)', backgroundColor: 'var(--bg-tertiary)', padding: '2px 8px', borderRadius: 'var(--r-sm)' }}>
                                Closed now
                              </span>
                            )}
                            {!closedNow && !venue.photo_url && crowdScore != null && (
                              <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: crowdInk, backgroundColor: `${crowdColor}12`, padding: '2px 8px', borderRadius: 'var(--r-sm)', display: 'flex', alignItems: 'center', gap: '3px' }}>
                                {ownerReportShown(prediction) ? `${((prediction?.ownerReport?.noun || 'venue').charAt(0).toUpperCase())}${(prediction?.ownerReport?.noun || 'venue').slice(1)} says ${crowdScore}` : `${crowdLabel} ${crowdScore}`}
                              </span>
                            )}
                            {/* Photo cards carry the bare percentage in their overlay, so
                                this names it. */}
                            {!closedNow && crowdLabel && (venue.photo_url || crowdScore == null) && (
                            <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy, display: 'flex', alignItems: 'center', gap: '3px' }}>
                              {Icons.clock(colors.navy, 12)} {ownerReportShown(prediction) ? crowdLabel : `${crowdLabel} (est.)`}
                            </span>
                            )}
                          </div>

                          {venue.addr && (
                            <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: '0 0 8px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{venue.addr}</p>
                          )}

                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
}
