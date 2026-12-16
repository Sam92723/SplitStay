require('dotenv').config();

const { createHash, randomBytes } = require('crypto');
const express = require('express');
const { Decimal128, MongoClient, ObjectId } = require('mongodb');
const path = require('path');

const app = express();
const port = process.env.PORT || 3000;
const client = new MongoClient(process.env.MONGODB_URI);
const database = process.env.MONGODB_DB;
const team = process.env.TEAM;
const maxBookingNights = 365;
const millisecondsPerNight = 24 * 60 * 60 * 1000;
const listingFields = {
  _id: 1,
  name: 1,
  address: 1,
  price: 1,
  bedrooms: 1,
  'review_scores.review_scores_rating': 1,
  'images.picture_url': 1
};
let filterOptions = { roomTypes: [], amenities: [] };
let allowedRoomTypes = new Set();
let allowedAmenities = new Set();

function parsePrice(value, label) {
  if (value === undefined || value === '') return { value: null };
  if (typeof value !== 'string' || !/^\d{1,12}(?:\.\d{1,2})?$/.test(value)) {
    return { error: `${label} must be a non-negative amount with up to two decimal places.` };
  }
  return { value: Decimal128.fromString(value) };
}

function parseInteger(value, label) {
  if (value === undefined || value === '') return { value: null };
  if (typeof value !== 'string' || !/^\d+(?:\.0+)?$/.test(value) || !Number.isSafeInteger(Number(value))) {
    return { error: `${label} must be a non-negative whole number.` };
  }
  return { value: Number(value) };
}

function parseBathrooms(value) {
  const parsed = parsePrice(value, 'Minimum bathrooms');
  if (parsed.error || parsed.value === null) return parsed;
  if (!Number.isInteger(Number(parsed.value.toString()) * 2)) {
    return { error: 'Minimum bathrooms must use whole or half-bath increments.' };
  }
  return parsed;
}

function parseRating(value) {
  if (value === undefined || value === '') return { value: null };
  if (typeof value !== 'string' || !/^\d(?:\.\d)?$/.test(value)) {
    return { error: 'Minimum rating must be from 0 to 5 in half-star increments.' };
  }
  const rating = Number(value);
  if (rating > 5 || !Number.isInteger(rating * 2)) {
    return { error: 'Minimum rating must be from 0 to 5 in half-star increments.' };
  }
  return { value: rating };
}

app.use(express.json({ limit: '20kb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/filter-options', (req, res) => {
  res.json(filterOptions);
});

function expenseCollection() {
  return client.db(process.env.APP_DB || 'info430_apps').collection(`${team}_expenses`);
}

function settlementCollection() {
  return client.db(process.env.APP_DB || 'info430_apps').collection(`${team}_settlements`);
}

function bookingCollection() {
  return client.db(process.env.APP_DB || 'info430_apps').collection(`${team}_bookings`);
}

function parseUtcDate(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return { error: `${label} must be a valid date in YYYY-MM-DD format.` };
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    return { error: `${label} must be a valid date in YYYY-MM-DD format.` };
  }
  return { value: date };
}

function expenseSummary(expenses, settlements = []) {
  const balances = new Map();
  const rows = expenses.map(expense => {
    const people = expense.people;
    const baseShare = Math.floor(expense.amountCents / people.length);
    const extraCents = expense.amountCents % people.length;
    const shares = people.map((person, index) => {
      const shareCents = baseShare + (index < extraCents ? 1 : 0);
      balances.set(person, (balances.get(person) || 0) + shareCents);
      return { person, amountCents: shareCents };
    });
    balances.set(expense.paidBy, (balances.get(expense.paidBy) || 0) - expense.amountCents);
    return {
      id: expense._id.toString(),
      description: expense.description,
      amountCents: expense.amountCents,
      paidBy: expense.paidBy,
      people,
      shares,
      createdAt: expense.createdAt
    };
  });
  const settlementRows = settlements.map(settlement => {
    balances.set(settlement.from, (balances.get(settlement.from) || 0) - settlement.amountCents);
    balances.set(settlement.to, (balances.get(settlement.to) || 0) + settlement.amountCents);
    return {
      id: settlement._id.toString(),
      from: settlement.from,
      to: settlement.to,
      amountCents: settlement.amountCents,
      status: 'Paid',
      createdAt: settlement.createdAt
    };
  });
  return {
    expenses: rows,
    settlements: settlementRows,
    balances: [...balances.entries()].map(([person, netCents]) => ({ person, netCents }))
      .sort((a, b) => a.person.localeCompare(b.person))
  };
}

app.get('/api/expenses', async (req, res) => {
  try {
    const [expenses, settlements] = await Promise.all([
      expenseCollection().find({}).sort({ createdAt: -1 }).limit(500).toArray(),
      settlementCollection().find({}).sort({ createdAt: -1 }).limit(500).toArray()
    ]);
    res.json(expenseSummary(expenses, settlements));
  } catch (error) {
    console.error('Expense list query failed:', error.name);
    res.status(500).json({ error: 'Could not load trip expenses. Please try again.' });
  }
});

app.post('/api/expenses', async (req, res) => {
  const { description, amount, paidBy, people } = req.body || {};
  if (typeof description !== 'string' || !description.trim() || description.trim().length > 100) {
    return res.status(400).json({ error: 'Enter a description up to 100 characters.' });
  }
  if (typeof amount !== 'string' || !/^\d{1,8}(?:\.\d{1,2})?$/.test(amount)) {
    return res.status(400).json({ error: 'Enter an amount from $0.01 to $99,999,999.99.' });
  }
  const amountCents = Math.round(Number(amount) * 100);
  if (amountCents < 1 || !Number.isSafeInteger(amountCents)) {
    return res.status(400).json({ error: 'Expense amount must be at least $0.01.' });
  }
  if (!Array.isArray(people) || people.length < 1 || people.length > 20
      || people.some(person => typeof person !== 'string' || !person.trim() || person.trim().length > 50)) {
    return res.status(400).json({ error: 'Add between 1 and 20 participant names, up to 50 characters each.' });
  }
  const cleanedPeople = [...new Map(people.map(person => [person.trim().toLocaleLowerCase(), person.trim()])).values()];
  if (cleanedPeople.length !== people.length) {
    return res.status(400).json({ error: 'Participant names must be unique for each expense.' });
  }
  if (typeof paidBy !== 'string' || !cleanedPeople.some(person => person.toLocaleLowerCase() === paidBy.trim().toLocaleLowerCase())) {
    return res.status(400).json({ error: 'The person who paid must be included in the split.' });
  }

  try {
    await expenseCollection().insertOne({
      description: description.trim(),
      amountCents,
      paidBy: cleanedPeople.find(person => person.toLocaleLowerCase() === paidBy.trim().toLocaleLowerCase()),
      people: cleanedPeople,
      createdAt: new Date()
    });
    res.status(201).json({ message: 'Expense saved.' });
  } catch (error) {
    console.error('Expense insert failed:', error.name);
    res.status(500).json({ error: 'Could not save this expense. Please try again.' });
  }
});

app.delete('/api/expenses/:expenseId', async (req, res) => {
  if (!ObjectId.isValid(req.params.expenseId)) {
    return res.status(400).json({ error: 'Choose a valid expense to delete.' });
  }

  try {
    const result = await expenseCollection().deleteOne({ _id: new ObjectId(req.params.expenseId) });
    if (!result.deletedCount) {
      return res.status(404).json({ error: 'This expense was already deleted or could not be found.' });
    }
    res.json({ message: 'Expense deleted. Balances have been updated.' });
  } catch (error) {
    console.error('Expense delete failed:', error.name);
    res.status(500).json({ error: 'Could not delete this expense. Please try again.' });
  }
});

app.post('/api/settlements', async (req, res) => {
  const { from, to, amount } = req.body || {};
  if (typeof from !== 'string' || !from.trim() || from.trim().length > 50
      || typeof to !== 'string' || !to.trim() || to.trim().length > 50) {
    return res.status(400).json({ error: 'Choose who is paying and who is receiving the payment.' });
  }
  if (from.trim() === to.trim()) {
    return res.status(400).json({ error: 'A person cannot pay themselves.' });
  }
  if (typeof amount !== 'string' || !/^\d{1,8}(?:\.\d{1,2})?$/.test(amount)) {
    return res.status(400).json({ error: 'Enter a payment amount from $0.01 to $99,999,999.99.' });
  }
  const amountCents = Math.round(Number(amount) * 100);
  if (amountCents < 1 || !Number.isSafeInteger(amountCents)) {
    return res.status(400).json({ error: 'Payment amount must be at least $0.01.' });
  }

  try {
    const [expenses, settlements] = await Promise.all([
      expenseCollection().find({}).sort({ createdAt: -1 }).limit(500).toArray(),
      settlementCollection().find({}).sort({ createdAt: -1 }).limit(500).toArray()
    ]);
    const balances = new Map(expenseSummary(expenses, settlements).balances.map(person => [person.person, person.netCents]));
    const amountOwed = balances.get(from.trim()) || 0;
    const amountDue = balances.get(to.trim()) || 0;
    if (amountOwed <= 0 || amountDue >= 0) {
      return res.status(400).json({ error: 'Choose someone who owes money and someone who is owed money.' });
    }
    if (amountCents > Math.min(amountOwed, -amountDue)) {
      return res.status(409).json({ error: 'Payment exceeds the balance between these people. Refresh balances and try again.' });
    }

    await settlementCollection().insertOne({
      from: from.trim(),
      to: to.trim(),
      amountCents,
      createdAt: new Date()
    });
    res.status(201).json({ message: 'Payment recorded and marked paid.' });
  } catch (error) {
    console.error('Settlement insert failed:', error.name);
    res.status(500).json({ error: 'Could not record this payment. Please try again.' });
  }
});

app.post('/api/bookings', async (req, res) => {
  const { listingId, checkIn, checkOut } = req.body || {};
  if (typeof listingId !== 'string' || !listingId.trim() || listingId.length > 100) {
    return res.status(400).json({ error: 'Choose a valid listing.' });
  }

  const parsedCheckIn = parseUtcDate(checkIn, 'Check-in');
  const parsedCheckOut = parseUtcDate(checkOut, 'Check-out');
  if (parsedCheckIn.error) return res.status(400).json({ error: parsedCheckIn.error });
  if (parsedCheckOut.error) return res.status(400).json({ error: parsedCheckOut.error });

  const startUtc = parsedCheckIn.value;
  const endUtc = parsedCheckOut.value;
  const nightCount = (endUtc.getTime() - startUtc.getTime()) / millisecondsPerNight;
  if (!Number.isInteger(nightCount) || nightCount < 1) {
    return res.status(400).json({ error: 'Check-out must be after check-in.' });
  }
  if (nightCount > maxBookingNights) {
    return res.status(400).json({ error: `A stay cannot exceed ${maxBookingNights} nights.` });
  }

  try {
    const listing = await client.db(database).collection('listingsAndReviews')
      .findOne({ _id: listingId.trim() }, { projection: { _id: 1 } });
    if (!listing) return res.status(404).json({ error: 'That listing could not be found.' });

    const occupiedNights = [];
    for (let time = startUtc.getTime(); time < endUtc.getTime(); time += millisecondsPerNight) {
      occupiedNights.push(new Date(time));
    }

    const cancellationToken = randomBytes(32).toString('hex');
    const result = await bookingCollection().insertOne({
      listingId: listing._id,
      startUtc,
      endUtc,
      occupiedNights,
      occupiesNights: true,
      status: 'confirmed',
      cancellationTokenHash: createHash('sha256').update(cancellationToken).digest('hex'),
      createdAt: new Date()
    });

    res.status(201).json({
      bookingId: result.insertedId.toString(),
      cancellationToken,
      checkIn,
      checkOut,
      message: 'Your stay is booked.'
    });
  } catch (error) {
    if (error.code === 11000
        && error.keyPattern?.listingId === 1
        && error.keyPattern?.occupiedNights === 1) {
      return res.status(409).json({ error: 'Those nights are already booked for this listing.' });
    }
    console.error('Booking insert failed:', error.name);
    res.status(500).json({ error: 'Could not book this stay. Please try again.' });
  }
});

app.post('/api/bookings/:bookingId/cancel', async (req, res) => {
  const { bookingId } = req.params;
  const { cancellationToken } = req.body || {};
  if (!/^[a-fA-F0-9]{24}$/.test(bookingId)) {
    return res.status(400).json({ error: 'Booking ID is invalid.' });
  }
  if (typeof cancellationToken !== 'string' || !/^[a-fA-F0-9]{64}$/.test(cancellationToken)) {
    return res.status(400).json({ error: 'A valid cancellation token is required.' });
  }

  try {
    const result = await bookingCollection().updateOne(
      {
        _id: new ObjectId(bookingId),
        cancellationTokenHash: createHash('sha256').update(cancellationToken).digest('hex'),
        occupiesNights: true
      },
      {
        $set: { occupiesNights: false, status: 'cancelled', cancelledAt: new Date() },
        $unset: { cancellationTokenHash: '' }
      }
    );
    if (!result.matchedCount) {
      return res.status(404).json({ error: 'Booking was not found or has already been cancelled.' });
    }
    res.json({ message: 'Your booking has been cancelled.' });
  } catch (error) {
    console.error('Booking cancellation failed:', error.name);
    res.status(500).json({ error: 'Could not cancel this booking. Please try again.' });
  }
});

app.get('/api/listings', async (req, res) => {
  if (req.query.location !== undefined && typeof req.query.location !== 'string') {
    return res.status(400).json({ error: 'Location must be a single text value.' });
  }
  if (req.query.checkIn !== undefined || req.query.checkOut !== undefined) {
    return res.status(400).json({ error: 'Date filtering is not supported by this dataset.' });
  }

  const minPrice = parsePrice(req.query.minPrice, 'Minimum price');
  const maxPrice = parsePrice(req.query.maxPrice, 'Maximum price');
  const minGuests = parseInteger(req.query.minGuests, 'Minimum guests');
  const minBedrooms = parseInteger(req.query.minBedrooms, 'Minimum bedrooms');
  const minBathrooms = parseBathrooms(req.query.minBathrooms);
  const minRating = parseRating(req.query.minRating);
  if (minPrice.error) return res.status(400).json({ error: minPrice.error });
  if (maxPrice.error) return res.status(400).json({ error: maxPrice.error });
  if (minGuests.error) return res.status(400).json({ error: minGuests.error });
  if (minBedrooms.error) return res.status(400).json({ error: minBedrooms.error });
  if (minBathrooms.error) return res.status(400).json({ error: minBathrooms.error });
  if (minRating.error) return res.status(400).json({ error: minRating.error });
  if (minPrice.value && maxPrice.value
      && Number(minPrice.value.toString()) > Number(maxPrice.value.toString())) {
    return res.status(400).json({ error: 'Minimum price cannot be higher than maximum price.' });
  }

  const roomType = req.query.roomType;
  if (roomType !== undefined && typeof roomType !== 'string') {
    return res.status(400).json({ error: 'Room type must be a single value.' });
  }
  if (roomType && !allowedRoomTypes.has(roomType)) {
    return res.status(400).json({ error: 'Choose a room type from the available options.' });
  }

  const rawAmenities = req.query.amenities;
  let amenities = [];
  if (rawAmenities !== undefined) {
    if (typeof rawAmenities === 'string') {
      amenities = [rawAmenities];
    } else if (Array.isArray(rawAmenities) && rawAmenities.every(value => typeof value === 'string')) {
      amenities = rawAmenities;
    } else {
      return res.status(400).json({ error: 'Amenities must be selected from the available options.' });
    }
  }
  amenities = [...new Set(amenities)];
  if (amenities.some(amenity => !allowedAmenities.has(amenity))) {
    return res.status(400).json({ error: 'Choose amenities from the available options.' });
  }

  const location = (req.query.location || '').trim().slice(0, 80);
  const filter = {
    'images.picture_url': { $type: 'string', $ne: '' }
  };

  const price = {};
  if (minPrice.value) price.$gte = minPrice.value;
  if (maxPrice.value) price.$lte = maxPrice.value;
  if (Object.keys(price).length) filter.price = price;
  if (minGuests.value > 0) filter.accommodates = { $gte: minGuests.value };
  if (minBedrooms.value > 0) filter.bedrooms = { $gte: minBedrooms.value };
  if (minBathrooms.value && Number(minBathrooms.value.toString()) > 0) {
    filter.bathrooms = { $gte: minBathrooms.value };
  }
  if (roomType) filter.room_type = roomType;
  if (amenities.length) filter.amenities = { $all: amenities };
  if (minRating.value > 0) {
    filter['review_scores.review_scores_rating'] = { $gte: minRating.value * 20 };
  }

  if (location) {
    const escapedLocation = location.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = new RegExp(escapedLocation, 'i');
    filter.$or = [
      { 'address.market': match },
      { 'address.suburb': match },
      { 'address.government_area': match },
      { 'address.street': match }
    ];
  }

  try {
    const [result] = await client.db(database).collection('listingsAndReviews').aggregate([
      { $match: filter },
      {
        $facet: {
          listings: [
            { $project: listingFields },
            { $limit: 24 }
          ],
          total: [{ $count: 'count' }]
        }
      }
    ])
      .toArray();

    const listings = result.listings.map(listing => ({
      id: listing._id.toString(),
      name: listing.name || 'Unnamed listing',
      location: [
        listing.address?.suburb,
        listing.address?.market || listing.address?.government_area,
        listing.address?.country
      ].filter(Boolean).join(', ') || 'Location not listed',
      price: listing.price == null ? null : Number(listing.price.toString()),
      bedrooms: Number.isInteger(listing.bedrooms) ? listing.bedrooms : null,
      rating: Number.isFinite(listing.review_scores?.review_scores_rating)
        ? listing.review_scores.review_scores_rating
        : null,
      image: listing.images?.picture_url || ''
    }));

    res.json({ listings, total: result.total[0]?.count || 0 });
  } catch (error) {
    console.error('Listing search query failed:', error.name);
    res.status(500).json({ error: 'Could not load listings. Please try again.' });
  }
});

async function start() {
  if (!process.env.MONGODB_URI || !database) {
    throw new Error('Set MONGODB_URI and MONGODB_DB in .env before starting the app.');
  }
  if (!team || !/^[a-zA-Z0-9_-]+$/.test(team)) {
    throw new Error('Set TEAM in .env to your team identifier before starting the app.');
  }
  await client.connect();
  await bookingCollection().createIndex(
    { listingId: 1, occupiedNights: 1 },
    {
      name: 'unique_active_listing_night',
      unique: true,
      partialFilterExpression: { occupiesNights: true }
    }
  );
  const collection = client.db(database).collection('listingsAndReviews');
  const [roomTypes, amenities] = await Promise.all([
    collection.distinct('room_type'),
    collection.distinct('amenities')
  ]);
  filterOptions = {
    roomTypes: roomTypes.filter(value => typeof value === 'string' && value.length > 0).sort(),
    amenities: amenities
      .filter(value => typeof value === 'string' && value.trim() && !value.startsWith('translation missing:'))
      .sort((a, b) => a.localeCompare(b))
  };
  allowedRoomTypes = new Set(filterOptions.roomTypes);
  allowedAmenities = new Set(filterOptions.amenities);

  app.listen(port, () => {
    const appUrl = process.env.CODESPACE_NAME && process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN
      ? `https://${process.env.CODESPACE_NAME}-${port}.${process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}`
      : `http://localhost:${port}`;
    console.log(`SplitStay is running at ${appUrl}`);
  });
}

start().catch(error => {
  console.error('Could not start SplitStay. Check the MongoDB settings in .env.');
  console.error('Startup error:', error.name, error.code || '');
  process.exitCode = 1;
});
