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
const money = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0
});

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
  card.append(photo, info);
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

searchListings();
