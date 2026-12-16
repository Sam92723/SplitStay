const form = document.querySelector('#search-form');
const filtersForm = document.querySelector('#filters-form');
const locationInput = document.querySelector('#location');
const listingsContainer = document.querySelector('#listings');
const statusMessage = document.querySelector('#status');
const resultCount = document.querySelector('#result-count');
const filterInputs = [
  'min-price',
  'max-price',
  'min-guests',
  'min-bedrooms',
  'min-bathrooms',
  'room-type',
  'min-rating'
].map(id => document.getElementById(id));
const roomTypeSelect = document.querySelector('#room-type');
const amenitySearch = document.querySelector('#amenity-search');
const amenityOptions = document.querySelector('#amenity-options');
const amenitySelectionCount = document.querySelector('#amenity-selection-count');
const filterOptionsStatus = document.querySelector('#filter-options-status');
const expenseForm = document.querySelector('#expense-form');
const expenseStatus = document.querySelector('#expense-status');
const expenseBalances = document.querySelector('#expense-balances');
const expenseList = document.querySelector('#expense-list');
const settlementForm = document.querySelector('#settlement-form');
const settlementFrom = document.querySelector('#settlement-from');
const settlementTo = document.querySelector('#settlement-to');
const settlementAmount = document.querySelector('#settlement-amount');
const settlementSubmit = document.querySelector('#settlement-submit');
const settlementStatus = document.querySelector('#settlement-status');
const settlementList = document.querySelector('#settlement-list');
let currentBalances = [];
const money = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0
});

function dollars(cents) {
  return (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

function makeExpenseLine(text) {
  const line = document.createElement('p');
  line.textContent = text;
  return line;
}

function updateSettlementAmountLimit(balances) {
  const fromBalance = balances.find(person => person.person === settlementFrom.value)?.netCents || 0;
  const toBalance = balances.find(person => person.person === settlementTo.value)?.netCents || 0;
  const maxCents = fromBalance > 0 && toBalance < 0
    ? Math.min(fromBalance, -toBalance)
    : 0;
  settlementAmount.max = (maxCents / 100).toFixed(2);
  settlementSubmit.disabled = maxCents === 0;
  if (maxCents > 0) {
    settlementAmount.value = (maxCents / 100).toFixed(2);
    settlementStatus.textContent = `Up to ${dollars(maxCents)} can be paid between these people.`;
  } else if (!balances.some(person => person.netCents > 0) || !balances.some(person => person.netCents < 0)) {
    settlementAmount.value = '';
    settlementStatus.textContent = 'There are no outstanding balances to settle.';
  } else {
    settlementAmount.value = '';
    settlementStatus.textContent = 'Choose someone who owes money and someone who is owed money.';
  }
}

function populateSettlementSelect(select, people, placeholder, describeBalance) {
  const previous = select.value;
  select.replaceChildren();
  const first = document.createElement('option');
  first.value = '';
  first.textContent = placeholder;
  select.append(first);
  for (const person of people) {
    const option = document.createElement('option');
    option.value = person.person;
    option.textContent = `${person.person} · ${describeBalance(dollars(Math.abs(person.netCents)))}`;
    select.append(option);
  }
  if (people.some(person => person.person === previous)) select.value = previous;
}

function getSavedBookings() {
  try {
    const bookings = JSON.parse(sessionStorage.getItem('splitstay-bookings') || '[]');
    return Array.isArray(bookings) ? bookings : [];
  } catch {
    return [];
  }
}

function saveBookings(bookings) {
  sessionStorage.setItem('splitstay-bookings', JSON.stringify(bookings));
}

function setBookingFeedback(status, message, type = 'status') {
  status.textContent = message;
  status.classList.toggle('is-error', type === 'error');
  status.classList.toggle('is-success', type === 'success');
  status.setAttribute('role', type === 'error' ? 'alert' : 'status');
}

function addCancellationButton(container, booking, status) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'cancel-booking';
  button.textContent = `Cancel ${booking.checkIn} to ${booking.checkOut}`;
  button.addEventListener('click', async () => {
    button.disabled = true;
    setBookingFeedback(status, 'Cancelling your stay…');
    try {
      const response = await fetch(`/api/bookings/${encodeURIComponent(booking.bookingId)}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cancellationToken: booking.cancellationToken })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not cancel this booking.');
      try {
        saveBookings(getSavedBookings().filter(saved => saved.bookingId !== booking.bookingId));
      } catch {
        setBookingFeedback(status, 'Your booking was cancelled. This browser could not clear its saved cancellation option.', 'error');
      }
      button.remove();
      if (!status.classList.contains('is-error')) {
        setBookingFeedback(status, result.message, 'success');
      }
    } catch (error) {
      button.disabled = false;
      setBookingFeedback(status, error instanceof Error && error.message
        ? error.message
        : 'Could not cancel this booking. Please try again.', 'error');
    }
  });
  container.append(button);
}

async function loadExpenses() {
  try {
    const response = await fetch('/api/expenses');
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not load trip expenses.');
    currentBalances = data.balances;

    expenseBalances.replaceChildren();
    for (const balance of data.balances) {
      const card = document.createElement('article');
      card.className = `balance-card${balance.netCents < 0 ? ' is-credit' : ''}`;
      const name = document.createElement('strong');
      name.textContent = balance.person;
      const amount = document.createElement('span');
      amount.textContent = balance.netCents > 0
        ? `owes ${dollars(balance.netCents)}`
        : balance.netCents < 0 ? `is owed ${dollars(-balance.netCents)}` : 'settled up';
      card.append(name, amount);
      expenseBalances.append(card);
    }

    const debtors = data.balances.filter(person => person.netCents > 0);
    const creditors = data.balances.filter(person => person.netCents < 0);
    populateSettlementSelect(settlementFrom, debtors, 'Choose someone who owes', amount => `owes ${amount}`);
    populateSettlementSelect(settlementTo, creditors, 'Choose someone who is owed', amount => `is owed ${amount}`);
    updateSettlementAmountLimit(data.balances);

    settlementList.replaceChildren();
    for (const settlement of data.settlements) {
      const card = document.createElement('article');
      card.className = 'settlement-card';
      const details = document.createElement('div');
      details.className = 'settlement-details';
      const title = document.createElement('strong');
      title.textContent = `${settlement.from} paid ${settlement.to}`;
      const date = document.createElement('span');
      date.textContent = new Date(settlement.createdAt).toLocaleString();
      details.append(title, date);
      const paid = document.createElement('span');
      paid.className = 'paid-status';
      paid.textContent = 'Paid';
      const amount = document.createElement('strong');
      amount.textContent = dollars(settlement.amountCents);
      card.append(details, paid, amount);
      settlementList.append(card);
    }
    if (!data.settlements.length) {
      settlementList.append(makeExpenseLine('No payments recorded yet.'));
    }

    expenseList.replaceChildren();
    for (const expense of data.expenses) {
      const card = document.createElement('article');
      card.className = 'expense-card';
      const heading = document.createElement('div');
      heading.className = 'expense-card-heading';
      const title = document.createElement('strong');
      title.textContent = expense.description;
      const total = document.createElement('strong');
      total.textContent = dollars(expense.amountCents);
      heading.append(title, total);
      card.append(heading, makeExpenseLine(`Paid by ${expense.paidBy} · shared by ${expense.people.join(', ')}`));
      const shares = document.createElement('ul');
      for (const share of expense.shares) {
        const item = document.createElement('li');
        item.textContent = `${share.person}: ${dollars(share.amountCents)}`;
        shares.append(item);
      }
      const deleteButton = document.createElement('button');
      deleteButton.type = 'button';
      deleteButton.className = 'delete-expense';
      deleteButton.textContent = 'Delete expense';
      deleteButton.setAttribute('aria-label', `Delete expense: ${expense.description}`);
      deleteButton.addEventListener('click', async () => {
        const confirmed = window.confirm(
          `Delete “${expense.description}”? Balances will be recalculated. Recorded payments stay in payment history.`
        );
        if (!confirmed) return;

        deleteButton.disabled = true;
        expenseStatus.textContent = 'Deleting expense…';
        try {
          const response = await fetch(`/api/expenses/${encodeURIComponent(expense.id)}`, { method: 'DELETE' });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || 'Could not delete this expense.');
          await loadExpenses();
          expenseStatus.textContent = result.message;
        } catch (error) {
          deleteButton.disabled = false;
          expenseStatus.textContent = error instanceof Error && error.message
            ? error.message
            : 'Could not delete this expense. Please try again.';
        }
      });
      card.append(shares, deleteButton);
      expenseList.append(card);
    }
    if (!data.expenses.length) expenseStatus.textContent = 'No trip expenses yet. Add the first one above.';
    else expenseStatus.textContent = '';
  } catch (error) {
    expenseStatus.textContent = error instanceof Error && error.message
      ? error.message
      : 'Could not load trip expenses. Please try again.';
  }
}

function createListingCard(listing) {
  const card = document.createElement('article');
  card.className = 'listing-card';

  const photo = document.createElement('div');
  photo.className = 'listing-photo';
  const image = document.createElement('img');
  image.src = listing.image;
  image.alt = listing.name;
  image.loading = 'lazy';
  image.referrerPolicy = 'no-referrer';
  image.addEventListener('error', () => image.remove(), { once: true });
  photo.append(image);

  const rating = document.createElement('span');
  rating.className = 'rating';
  rating.textContent = listing.rating == null
    ? 'New'
    : `★ ${(listing.rating / 20).toFixed(1)}`;
  photo.append(rating);

  const info = document.createElement('div');
  info.className = 'listing-info';

  const address = document.createElement('p');
  address.className = 'listing-location';
  address.textContent = listing.location;

  const name = document.createElement('h3');
  name.className = 'listing-name';
  name.textContent = listing.name;

  const price = document.createElement('p');
  price.className = 'listing-price';
  if (listing.price == null) {
    price.textContent = 'Price not listed';
  } else {
    const amount = document.createElement('strong');
    amount.textContent = money.format(listing.price);
    price.append(amount, ' / night');
  }

  info.append(address, name, price);
  const bookingForm = document.createElement('form');
  bookingForm.className = 'booking-form';
  bookingForm.setAttribute('aria-label', `Book ${listing.name}`);

  const checkInLabel = document.createElement('label');
  checkInLabel.textContent = 'Check-in';
  const checkInInput = document.createElement('input');
  checkInInput.type = 'date';
  checkInInput.name = 'checkIn';
  checkInInput.required = true;
  checkInLabel.append(checkInInput);

  const checkOutLabel = document.createElement('label');
  checkOutLabel.textContent = 'Check-out';
  const checkOutInput = document.createElement('input');
  checkOutInput.type = 'date';
  checkOutInput.name = 'checkOut';
  checkOutInput.required = true;
  checkOutLabel.append(checkOutInput);

  const bookButton = document.createElement('button');
  bookButton.type = 'submit';
  bookButton.textContent = 'Book these dates';

  const bookingStatus = document.createElement('p');
  bookingStatus.className = 'booking-status';
  bookingStatus.setAttribute('role', 'status');
  const clearBookingError = () => {
    if (bookingStatus.classList.contains('is-error')) setBookingFeedback(bookingStatus, '');
  };
  for (const input of [checkInInput, checkOutInput]) {
    input.addEventListener('input', clearBookingError);
    input.addEventListener('change', clearBookingError);
  }

  const savedBookings = document.createElement('div');
  savedBookings.className = 'saved-bookings';
  for (const booking of getSavedBookings().filter(saved => saved.listingId === listing.id)) {
    addCancellationButton(savedBookings, booking, bookingStatus);
  }

  bookingForm.append(checkInLabel, checkOutLabel, bookButton, bookingStatus);
  bookingForm.addEventListener('submit', async event => {
    event.preventDefault();
    bookButton.disabled = true;
    setBookingFeedback(bookingStatus, 'Checking availability…');
    try {
      const response = await fetch('/api/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          listingId: listing.id,
          checkIn: checkInInput.value,
          checkOut: checkOutInput.value
        })
      });
      let result;
      try {
        result = await response.json();
      } catch {
        setBookingFeedback(bookingStatus, 'The booking service returned an unexpected response. Please try again.', 'error');
        return;
      }
      if (!response.ok) {
        const message = response.status === 409
          ? 'Those nights are already booked for this listing. Choose different dates and try again.'
          : result.error || 'Could not book this stay. Please try again.';
        setBookingFeedback(bookingStatus, message, 'error');
        return;
      }

      const booking = {
        bookingId: result.bookingId,
        cancellationToken: result.cancellationToken,
        listingId: listing.id,
        checkIn: result.checkIn,
        checkOut: result.checkOut
      };
      let successMessage = result.message;
      try {
        saveBookings([...getSavedBookings(), booking]);
      } catch {
        successMessage = `Booked. Save this cancellation token: ${result.cancellationToken}`;
      }
      addCancellationButton(savedBookings, booking, bookingStatus);
      setBookingFeedback(bookingStatus, successMessage, 'success');
      bookingForm.reset();
    } catch (error) {
      const message = error instanceof TypeError
        ? 'Could not reach the booking service. Check your connection and try again.'
        : error instanceof Error && error.message
          ? error.message
          : 'Could not book this stay. Please try again.';
      setBookingFeedback(bookingStatus, message, 'error');
    } finally {
      bookButton.disabled = false;
    }
  });

  card.append(photo, info, bookingForm, savedBookings);
  return card;
}

function updateAmenitySelectionCount() {
  const count = amenityOptions.querySelectorAll('input[name="amenities"]:checked').length;
  amenitySelectionCount.textContent = `${count} selected`;
}

function filterAmenityOptions() {
  const search = amenitySearch.value.trim().toLocaleLowerCase();
  for (const label of amenityOptions.children) {
    label.hidden = !label.dataset.amenity.toLocaleLowerCase().includes(search);
  }
}

async function loadFilterOptions() {
  const response = await fetch('/api/filter-options');
  const options = await response.json();
  if (!response.ok) throw new Error(options.error || 'Could not load filter options.');

  for (const roomType of options.roomTypes) {
    const option = document.createElement('option');
    option.value = roomType;
    option.textContent = roomType;
    roomTypeSelect.append(option);
  }

  for (const amenity of options.amenities) {
    const label = document.createElement('label');
    label.className = 'amenity-option';
    label.dataset.amenity = amenity;

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.name = 'amenities';
    checkbox.value = amenity;
    checkbox.addEventListener('change', updateAmenitySelectionCount);

    const text = document.createElement('span');
    text.textContent = amenity;
    label.append(checkbox, text);
    amenityOptions.append(label);
  }
  updateAmenitySelectionCount();
}

async function searchListings() {
  statusMessage.textContent = 'Finding stays for you…';
  resultCount.textContent = '';
  listingsContainer.replaceChildren();

  try {
    const query = new URLSearchParams();
    const location = locationInput.value.trim();
    if (location) query.set('location', location);
    for (const input of filterInputs) {
      if (input.value) query.set(input.name, input.value);
    }
    for (const checkbox of amenityOptions.querySelectorAll('input[name="amenities"]:checked')) {
      query.append('amenities', checkbox.value);
    }

    const response = await fetch(`/api/listings?${query}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Search failed.');

    resultCount.textContent = `${data.total} matching ${data.total === 1 ? 'listing' : 'listings'}`;
    if (data.total === 0) {
      statusMessage.textContent = 'No listings match these filters. Try changing your search.';
    } else if (data.total > data.listings.length) {
      statusMessage.textContent = `Showing the first ${data.listings.length} of ${data.total} matching listings.`;
    } else {
      statusMessage.textContent = '';
    }
    listingsContainer.replaceChildren(...data.listings.map(createListingCard));
  } catch (error) {
    statusMessage.textContent = error instanceof Error && error.message
      ? error.message
      : 'We could not load stays right now. Please try again.';
  }
}

for (const button of document.querySelectorAll('.stepper-button')) {
  const input = document.getElementById(button.dataset.target);
  const updateDisabledState = () => {
    button.disabled = Number(input.value || 0) <= Number(input.min || 0)
      && Number(button.dataset.step) < 0;
  };
  button.addEventListener('click', () => {
    const next = Math.max(Number(input.min || 0), Number(input.value || 0) + Number(button.dataset.step));
    input.value = String(Number(next.toFixed(2)));
    updateDisabledState();
  });
  input.addEventListener('input', updateDisabledState);
  updateDisabledState();
}

amenitySearch.addEventListener('input', filterAmenityOptions);

form.addEventListener('submit', event => {
  event.preventDefault();
  searchListings();
});

filtersForm.addEventListener('submit', event => {
  event.preventDefault();
  searchListings();
});

document.querySelector('#clear-filters').addEventListener('click', () => {
  filtersForm.reset();
  updateAmenitySelectionCount();
  filterAmenityOptions();
  searchListings();
});

loadFilterOptions().catch(error => {
  filterOptionsStatus.textContent = error instanceof Error && error.message
    ? error.message
    : 'Could not load filter options. Please try again.';
});

expenseForm.addEventListener('submit', async event => {
  event.preventDefault();
  expenseStatus.textContent = 'Saving expense…';
  const values = new FormData(expenseForm);
  const body = {
    description: values.get('description'),
    amount: values.get('amount'),
    paidBy: values.get('paidBy'),
    people: String(values.get('people')).split(',').map(person => person.trim()).filter(Boolean)
  };
  try {
    const response = await fetch('/api/expenses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not save this expense.');
    expenseForm.reset();
    expenseStatus.textContent = result.message;
    await loadExpenses();
  } catch (error) {
    expenseStatus.textContent = error instanceof Error && error.message
      ? error.message
      : 'Could not save this expense. Please try again.';
  }
});

settlementFrom.addEventListener('change', () => {
  updateSettlementAmountLimit(currentBalances);
});

settlementTo.addEventListener('change', () => {
  updateSettlementAmountLimit(currentBalances);
});

settlementForm.addEventListener('submit', async event => {
  event.preventDefault();
  settlementSubmit.disabled = true;
  settlementStatus.textContent = 'Recording payment…';
  const values = new FormData(settlementForm);
  try {
    const response = await fetch('/api/settlements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: values.get('from'),
        to: values.get('to'),
        amount: values.get('amount')
      })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not record this payment.');
    settlementForm.reset();
    await loadExpenses();
    settlementStatus.textContent = result.message;
  } catch (error) {
    settlementStatus.textContent = error instanceof Error && error.message
      ? error.message
      : 'Could not record this payment. Please try again.';
    settlementSubmit.disabled = false;
  }
});

searchListings();
loadExpenses();
