require('dotenv').config();

const assert = require('node:assert/strict');
const { randomInt } = require('node:crypto');
const { MongoClient } = require('mongodb');

const baseUrl = process.env.APP_URL || 'http://localhost:3000';
const millisecondsPerNight = 24 * 60 * 60 * 1000;
const testBookings = [];

async function postJson(path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  return { status: response.status, body: await response.json() };
}

async function createBooking(listingId, checkIn, checkOut) {
  const result = await postJson('/api/bookings', { listingId, checkIn, checkOut });
  if (result.status === 201) {
    testBookings.push({
      bookingId: result.body.bookingId,
      cancellationToken: result.body.cancellationToken,
      cancelled: false
    });
  }
  return result;
}

async function cancelBooking(booking) {
  const result = await postJson(`/api/bookings/${booking.bookingId}/cancel`, {
    cancellationToken: booking.cancellationToken
  });
  if (result.status !== 200 && result.status !== 404) {
    throw new Error(`Cancellation returned HTTP ${result.status}.`);
  }
  booking.cancelled = true;
}

function dateText(date) {
  return date.toISOString().slice(0, 10);
}

async function main() {
  if (!process.env.MONGODB_URI || !process.env.MONGODB_DB || !process.env.TEAM) {
    throw new Error('Set MONGODB_URI, MONGODB_DB, and TEAM in .env before running this test.');
  }

  const client = new MongoClient(process.env.MONGODB_URI);
  try {
    await client.connect();
    const source = client.db(process.env.MONGODB_DB).collection('listingsAndReviews');
    const listing = await source.findOne({}, { projection: { _id: 1 } });
    if (!listing || typeof listing._id !== 'string') {
      throw new Error('Could not find a listing with a string _id in listingsAndReviews.');
    }

    const appDatabase = client.db(process.env.APP_DB || 'info430_apps');
    const bookings = appDatabase.collection(`${process.env.TEAM}_bookings`);
    const indexes = await bookings.indexes();
    const uniqueIndex = indexes.find(index => index.name === 'unique_active_listing_night');
    assert.ok(
      uniqueIndex && uniqueIndex.unique
        && uniqueIndex.partialFilterExpression?.occupiesNights === true,
      'The active listing-night unique index must exist before testing.'
    );

    let startUtc;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const offset = randomInt(0, 3650);
      const candidate = new Date(Date.UTC(2100, 0, 1) + offset * millisecondsPerNight);
      const candidateNights = Array.from({ length: 5 }, (_, night) =>
        new Date(candidate.getTime() + night * millisecondsPerNight));
      const existing = await bookings.countDocuments({
        listingId: listing._id,
        occupiesNights: true,
        occupiedNights: { $in: candidateNights }
      });
      if (existing === 0) {
        startUtc = candidate;
        break;
      }
    }
    if (!startUtc) throw new Error('Could not find an unused test date range.');

    const checkInA = dateText(startUtc);
    const checkOutA = dateText(new Date(startUtc.getTime() + 3 * millisecondsPerNight));
    const checkInB = dateText(new Date(startUtc.getTime() + 2 * millisecondsPerNight));
    const checkOutB = dateText(new Date(startUtc.getTime() + 5 * millisecondsPerNight));

    let ready = 0;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const submitTogether = (checkIn, checkOut) => {
      ready += 1;
      if (ready === 2) release();
      return gate.then(() => createBooking(listing._id, checkIn, checkOut));
    };
    const [first, second] = await Promise.all([
      submitTogether(checkInA, checkOutA),
      submitTogether(checkInB, checkOutB)
    ]);

    assert.deepEqual(
      [first.status, second.status].sort((a, b) => a - b),
      [201, 409],
      'Exactly one of the overlapping requests should be confirmed.'
    );
    const winner = first.status === 201 ? first : second;
    const activeSharedNightCount = await bookings.countDocuments({
      listingId: listing._id,
      occupiesNights: true,
      occupiedNights: new Date(startUtc.getTime() + 2 * millisecondsPerNight)
    });
    assert.equal(activeSharedNightCount, 1);
    console.log(`Request A: HTTP ${first.status}; Request B: HTTP ${second.status}`);
    console.log(`Active bookings for their shared night: ${activeSharedNightCount}`);

    const winnerRecord = testBookings.find(booking => booking.bookingId === winner.body.bookingId);
    await cancelBooking(winnerRecord);
    const replacement = await createBooking(listing._id, checkInA, checkOutA);
    assert.equal(replacement.status, 201, 'Cancellation should release the occupied nights.');
    const replacementRecord = testBookings.find(booking => booking.bookingId === replacement.body.bookingId);
    await cancelBooking(replacementRecord);

    const remainingActive = await bookings.countDocuments({
      listingId: listing._id,
      occupiesNights: true,
      occupiedNights: { $in: Array.from({ length: 5 }, (_, night) =>
        new Date(startUtc.getTime() + night * millisecondsPerNight)) }
    });
    assert.equal(remainingActive, 0);
    console.log('Cancellation released the nights; the replacement booking succeeded.');
    console.log('PASS: no double booking occurred.');
  } finally {
    for (const booking of testBookings.filter(item => !item.cancelled)) {
      try {
        await cancelBooking(booking);
      } catch (error) {
        console.error('Could not clean up a test booking:', error.name);
        process.exitCode = 1;
      }
    }
    await client.close();
  }
}

main().catch(error => {
  console.error('Booking concurrency test failed:', error.message);
  console.error(`Make sure the app is running at ${baseUrl}.`);
  process.exitCode = 1;
});
