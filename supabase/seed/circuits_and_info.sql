-- =============================================================================
-- Silver Arrow F1 Ticket Booking — Informational Circuit & Travel Guides Seed
-- Safe & idempotent: populates public.circuits with factual airport, transport,
-- parking, and timezone data and links existing public.races rows.
-- Note: Informational links/guidance only — Silver Arrow does not bundle travel.
-- =============================================================================

insert into public.circuits (
  id, name, city, country, country_code, continent, length_km, timezone,
  airport_info, transport_info, parking_info, travel_guidance, asset_license_note
) values
(
  'albert-park', 'Albert Park Circuit', 'Melbourne', 'Australia', 'AU', 'asia-pacific', 5.278, 'Australia/Melbourne',
  'Melbourne Airport (MEL, ~25 km north) connects to Southern Cross Station via SkyBus.',
  'Yarra Trams Routes 96 and 12 stop directly outside Albert Park gates; event-day trams are typically free for ticket holders.',
  'No general public spectator parking on circuit grounds; use city public parking and tram shuttles.',
  'Bring layered weather gear and sun protection. Gates typically open early morning for support categories. Informational only — not sold by Silver Arrow.',
  'Text-only factual guide; no third-party licensed circuit imagery attached'
),
(
  'suzuka', 'Suzuka International Racing Course', 'Suzuka', 'Japan', 'JP', 'asia-pacific', 5.807, 'Asia/Tokyo',
  'Chubu Centrair International Airport (NGO, Nagoya) is the nearest major international hub (~80 min by train/bus).',
  'Take Kintetsu Railway to Shiroko Station, then dedicated shuttle bus to the circuit, or JR Kansai Line / Ise Railway to Suzuka Circuit Ino Station.',
  'Limited pre-booked official circuit parking only; public transit via Nagoya/Osaka is strongly recommended.',
  'Expect significant post-race queues at Shiroko and Ino stations; plan return train bookings with ample buffer. Informational only — not sold by Silver Arrow.',
  'Text-only factual guide; no third-party licensed circuit imagery attached'
),
(
  'miami-autodrome', 'Miami International Autodrome', 'Miami', 'United States', 'US', 'americas', 5.412, 'America/New_York',
  'Miami International Airport (MIA) and Fort Lauderdale–Hollywood International Airport (FLL) are both within ~25–35 minutes without heavy traffic.',
  'Brightline rail to Aventura Station with event shuttles, Metrorail connections, and designated rideshare zones.',
  'Paid on-site lots require advance passes; satellite park-and-ride shuttles are normally available.',
  'Miami Gardens experiences high heat and humidity; stay hydrated and check clear-bag entry rules before arrival. Informational only — not sold by Silver Arrow.',
  'Text-only factual guide; no third-party licensed circuit imagery attached'
),
(
  'monaco', 'Circuit de Monaco', 'Monte Carlo', 'Monaco', 'MC', 'europe', 3.337, 'Europe/Monaco',
  'Nice Côte d''Azur Airport (NCE, ~22 km west) connects via TER regional train (~25–30 min) or express bus.',
  'TER coastal trains to Monaco-Monte-Carlo station are the fastest access option from Nice, Menton, and Cannes.',
  'Central street-circuit parking is severely restricted on race weekend; book outer park-and-ride options or arrive by rail.',
  'Elevated street viewpoints involve many stairs and walking. Confirm your exact grandstand gate sector before crossing the track bridges. Informational only.',
  'Text-only factual guide; no third-party licensed circuit imagery attached'
),
(
  'silverstone', 'Silverstone Circuit', 'Silverstone', 'United Kingdom', 'GB', 'europe', 5.891, 'Europe/London',
  'London Luton (LTN), Birmingham (BHX), and London Heathrow (LHR) are the closest major airports (~60–90 min by road/rail).',
  'Dedicated event shuttle buses operate from Milton Keynes Central, Northampton, and Banbury rail stations.',
  'Advance parking permits are mandatory for on-site grass car parks; arrive early to beat A43 traffic queues.',
  'British summer weather can change quickly — pack waterproof layers and comfortable walking shoes for open parkland. Informational only.',
  'Text-only factual guide; no third-party licensed circuit imagery attached'
),
(
  'monza', 'Autodromo Nazionale Monza', 'Monza', 'Italy', 'IT', 'europe', 5.793, 'Europe/Rome',
  'Milan Linate (LIN), Malpensa (MXP), and Bergamo (BGY) all serve the Milan metropolitan area.',
  'Regional trains run from Milano Centrale / Porta Garibaldi to Monza and Biassono-Lesmo stations, paired with black-line park shuttles.',
  'Designated outer car parks connect via shuttle buses; traffic inside Monza Park is closed to private vehicles.',
  'Expect long walks through Parco di Monza between gates and stands. Bring cashless payment plus a small water bottle per venue policy. Informational only.',
  'Text-only factual guide; no third-party licensed circuit imagery attached'
),
(
  'marina-bay', 'Marina Bay Street Circuit', 'Marina Bay', 'Singapore', 'SG', 'asia-pacific', 4.940, 'Asia/Singapore',
  'Singapore Changi Airport (SIN) connects directly to downtown via the East-West MRT line (~30–40 min).',
  'MRT stations (Promenade, Esplanade, City Hall, Raffles Place, Bayfront) provide fast access to specific circuit Zone gates.',
  'Extensive road closures surround Marina Bay during the night-race weekend; public MRT transit is strongly recommended.',
  'Check your ticket Zone (1–4) to use the nearest MRT exit. Bring lightweight clothing and ear protection for humid night sessions. Informational only.',
  'Text-only factual guide; no third-party licensed circuit imagery attached'
),
(
  'cota', 'Circuit of The Americas', 'Austin', 'United States', 'US', 'americas', 5.513, 'America/Chicago',
  'Austin-Bergstrom International Airport (AUS) is located ~15 minutes northwest of the circuit.',
  'Event shuttle buses run from Downtown Austin (Waterloo Park / Travis County Expo Center) with dedicated rideshare drop-offs.',
  'On-site parking passes must be purchased in advance; third-party lots operate along FM 812 and Elroy Road.',
  'COTA spans hilly terrain with steep climbs (especially Turn 1). Wear sturdy footwear, sunscreen, and a hat. Informational only — not sold by Silver Arrow.',
  'Text-only factual guide; no third-party licensed circuit imagery attached'
),
(
  'yas-marina', 'Yas Marina Circuit', 'Yas Island', 'UAE', 'AE', 'middle-east', 5.281, 'Asia/Dubai',
  'Zayed International Airport (AUH, Abu Dhabi) is ~10–15 minutes away; Dubai International (DXB) is ~75–90 minutes by road.',
  'Taxis, rideshares, and Yas Express complimentary island shuttles link Yas Mall, hotels, and circuit grandstand gates.',
  'Dedicated parking lots are assigned by ticket gate colour; follow Yas Island signage closely on twilight race days.',
  'Warm afternoons cool quickly after sunset during twilight/night running. Check gate colour printed on your pass. Informational only.',
  'Text-only factual guide; no third-party licensed circuit imagery attached'
)
on conflict (id) do update set
  airport_info = excluded.airport_info,
  transport_info = excluded.transport_info,
  parking_info = excluded.parking_info,
  travel_guidance = excluded.travel_guidance,
  timezone = excluded.timezone,
  updated_at = now();

update public.races set circuit_id = 'albert-park',     timezone = 'Australia/Melbourne' where id = 'aus-2026';
update public.races set circuit_id = 'suzuka',          timezone = 'Asia/Tokyo'          where id = 'jpn-2026';
update public.races set circuit_id = 'miami-autodrome', timezone = 'America/New_York'    where id = 'mia-2026';
update public.races set circuit_id = 'monaco',          timezone = 'Europe/Monaco'       where id = 'mon-2026';
update public.races set circuit_id = 'silverstone',     timezone = 'Europe/London'       where id = 'gbr-2026';
update public.races set circuit_id = 'monza',           timezone = 'Europe/Rome'         where id = 'ita-2026';
update public.races set circuit_id = 'marina-bay',      timezone = 'Asia/Singapore'      where id = 'sgp-2026';
update public.races set circuit_id = 'cota',            timezone = 'America/Chicago'     where id = 'usa-2026';
update public.races set circuit_id = 'yas-marina',      timezone = 'Asia/Dubai'          where id = 'uae-2026';
