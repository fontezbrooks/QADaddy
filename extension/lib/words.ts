// The words that a name may have to be shown in the file for an AI tool, see cli/shapes.ts, and that a part of a path has to have to stay
// in the description of an API, see openapi-paths.ts. Each of them says nothing about a person or a site, because many sites use it: it stands in names of fields, parameters and paths of at least 5 of 701 providers of public APIs (3 letters: 8,
// 2 letters: 20), or in a registered HTTP header. First names and common passwords that fewer than 10 providers use are left out.
// Counted in the openapi-directory of APIs.guru (CC0 1.0), commit f04b8d0. Headers: the field name registry of IANA.

const LIST = `
abandoned abbr abbreviation abilities abort about above absent absolute abstract abuse acceleration accept acceptable acceptance accepted
acceptor accepts access accessed accessibility accessible accession account accounting accounts accrual accumulated accuracy acknowledge
acknowledged acknowledgement acl acquire acquired acquirer acquiring acquisition acronym across action actions activate activated
activation activations active activities activity actor actors actual adapter adapters adaptive add added addition additional additions
addon addons addr address address1 address2 address3 address4 addresses adds adjust adjusted adjustment adjustments admin administration
administrative administrator administrators admins admission ads adult advance advanced advertising advice advisory affected affiliate
affiliation affinity after age agency agent agents aggregate aggregated aggregates aggregation aggregations agreed agreement agreements
ahead air airline airport alarm album albums alert alerts algo algorithm algorithms alias aliases align alignment alive all allocated
allocation allocations allow allowable allowance allowed allows alpha alpha2 alpn already alt alternate alternates alternative
alternatives altitude always amazon ambient amended amendment amenities amount amounts analyses analysis analytics analyze ancestor
ancestors anchor and android angle animation annotation annotations announcement announcements annual anomaly anon anonymize anonymized
anonymous answer answered answers antenna anti any api apikey apikeys apim apis apns app appearance appearances append apple appliance
applicable application applications applied applies apply appointment appointments approval approvals approve approved approver
approximate apps architecture archive archived archives are area areas args argument arguments armor arn arrangement array arrival art
article articles artifact artifacts artist artists artwork as ascending ascii ask asn asns aspect assemblies assembly assertion assessment
assessments asset assets assign assignable assigned assignee assignees assignment assignments assistance assistant associate associated
association associations async at atom attach attached attachment attachments attempt attempted attempts attendance attendee attendees
attention attestation attested attr attribute attributes attribution auction audience audiences audio audit auditing audits auth
authenticate authenticated authentication authenticity author authorisation authorised authorities authority authorization authorizations
authorize authorized authors auto autocomplete automated automatic automatically automation automations autoplay avail availabilities
availability available avatar avatars average avg avoid avs await awaiting award awarded awards away aws axes axis azimuth azure back
backend backfill background backgrounds backoff backup backups bad badge badges balance balancer balancers balances balancing band bands
bandwidth bank banking banned banner banners bar barcode base base64 based baseline bases basic basis batch batches battery bbox bcc be
bearer bearing been before begin beginning begins behalf behavior behind below benchmark beneficiary benefit benefits best beta between
bias bic bid big bill billable billed billing bin binary bind binding bindings bio bios birth birthdate birthday bit bitrate bits
blacklist blacklisted blob blobs block blockchain blocked blocking blocklist blocks blog blue bluetooth board boarding boards bodies body
bold bonus book bookable booked booking bookings bookmark bookmarked bookmarks bool boolean boost boot bootstrap border bot bottom bounce
bounces bound boundary bounding bounds box boxes branch branches brand branded branding brands break breakdown breaks bridge brief
brightness broadcast broadcasts brokers browse browser browsers bucket buckets budget budgets buffer build building builds built bulk
bundle bundles burst bus business busy button buy buyer buyers buying by bypass byte bytes ca cache cached caches caching cadence cal calc
calculate calculated calculation calculator calendar calendars call callback called caller calling calls camera campaign campaigns can
canary cancel cancelation canceled cancellable cancellation cancellations cancelled candidate candidates canonical canvas cap capabilities
capability capable capacity capital capsule caption captions capture captured car card cardholder cardinality cards care carrier carriers
cart case cases cash cast cat catalog catalogs catch categories category cause causes cc cdn cell cells center centers cents cert
certificate certificates certifications certified certs chain challenge change changed changelog changes changeset channel channels
chapter chapters char character characteristics characters charge charged charges charging chars charset chart charts chassis chat check
checkbox checked checkin checking checklist checkout checks checksum child children choice choices chosen chunk cid cidr cidrs cipher
circuit citations cities city claim claimed claims class classes classification classifications classified classifier clause clauses clean
cleanup clear cleared clearing click clicked clicks client clientid clients clip clock clone cloned close closed closes closing cloud
cluster clusters cmd cname co co2 code code2 code3 codec codecs codes cohort col collaborator collaborators collapse collapsed collect
collected collection collections collector color colors colour column columns com combination combinations combine combined command
commands comment comments commerce commercial commission commissions commit commitment commits committed committee committer common comms
communication communications community companies company comparator compare comparison compatibility compatible compensation compile
complaint complaints complement complete completed completion completions complex complexity compliance compliant component components
composer composite composition compound compress compressed compression compute computed concat concealed conclusion concurrency
concurrent condition conditional conditions conf conference confidence confidential config configs configurable configuration
configurations configure configured confirm confirmation confirmations confirmed conflict conflicting conflicts connect connected
connection connections connectivity connector connectors consecutive consent consents consistency console consolidated consolidation
constraint constraints construction consumed consumer consumers consumption contact contacted contactless contacts container containers
contains content contents context contexts continent continuation continue continuous contract contracts contribution contributions
contributor contributors control controller controls conversation conversations conversion conversions convert converted cookie cookies
cooldown coordinate coordinates coordinator coords copy copyright core corporate correct corrected correction corrections correlation cors
cost costs count countdown counter counters counties countries country countrycode counts county coupon coupons course cover coverage
covered cpu cpus crawl crc32 create created creation creator credential credentials credit creditor credits criteria criterion critical
crm cron crop cross crypto csr csrf csrftoken css csv cuisine culture cumulative curated curr currencies currency current currently cursor
curve custom customer customers customization customized cve cvss cvv cycle cycles daily dash dashboard dashboards dasl data database
databases datacenter dataset datasets datasource datasources datastore datastores datatype date dates datetime dav day days db deactivate
deactivated deactivation deadline deal debit debt debtor debug decay decimal decimals decision decisions declaration declarations declared
decline declined decode decrypt decrypted dedicated deduction deductions def default defaults defer deferred defined definition
definitions degree delay delayed delegate delegated delegation deletable delete deleted deletion deletions delimiter deliver delivered
deliveries delivery delta demand demo demographics denied denominator deny depart department departments departure departures dependencies
dependency dependent dependents depends deploy deployable deployed deployment deployments deposit deprecated deprecation depth derived
desc descendants descending describe described description descriptions descriptive descriptor designation designator desired desk dest
destination destinations detach detached detail detailed details detect detected detection detector dev developer developers development
deviation device devices dhcp diagnosis diagnostic diagnostics dial dialog dictionaries dictionary diff difference different difficulty
digest digests digit digital digits dimension dimensions dir direct direction directions directive director directories directors
directory disable disabled disallow disallowed disambiguation disc discard disclaimer disclosure disconnect disconnected discount
discounted discounts discover discoverable discovered discovery discussion disk disks dismiss dismissed dispatch display displayed
disposable disposition dispute disputes dist distance distances distinct distinguished distribution distributions distributor district
districts division dkim dns do dob doc docker dockerfile docs document documentation documents does domain domains domestic dominant
donation done dont double down downgrade download downloadable downloaded downloading downloads downstream draft drain draw drive driver
drivers drives driving drop dropbox dropdown dropped dry dst dtmf dual due dump duplex duplicate duplicated duplicates duration during
duty dynamic each ean earliest early earned earnings echo edge edges edit editable edited edition editor editors edits education effect
effective effects efficiency effort egress elapsed elastic electronic element elements elevation eligibility eligible email emailed emails
embed embedded embedder emergency emoji emojis employee employees employer employment empty enable enabled enablement encode encoded
encoder encoding encrypt encrypted encryption end ended ending endpoint endpoints ends endtime energy enforce enforced enforcement
engagement engine engines english enhanced enqueue enqueued enrich enrichment enrolled enrollment entered enterprise entertainment entire
entities entitlement entitlements entity entries entry entrypoint enum enumeration env environment environments ephemeral episode episodes
epoch equal equals equipment equity equivalent err error errored errors escalation escrow estimate estimated estimates estimation eta etag
ethernet ethnicity eval evaluate evaluated evaluation evaluations evaluator even event events every evidence exact example examples
exceeded excel except exception exceptions excerpt exchange exclude excluded excludes excluding exclusion exclusions exclusive exec
executable execute executed execution executions executor exempt exemption exist existing exists exit exp expand expanded expect expected
expense expenses experience experiment experimental expiration expire expired expires expiring expiry explain explanation explicit exploit
export exportable exported exports expose exposed exposure expr expression expressions ext extend extended extension extensions external
externally extra extract extracted extraction extractor extras eye face facebook faces facet facets facilities facility fact factor
factors fade fail failed failover failure failures fallback false families family fare fast fault favicon favorite favorites favourite fax
feature featured features federal federation fee feed feedback feeds fees fetch field field1 field2 field3 fields file filename files
filesize filesystem filing fill filled filter filterable filtered filtering filters final finalize finalized finance financial find
findings fingerprint finish finished fips fire firewalls firm firmware first firstname fit fix fixed flag flagged flags flat flatten
flavor flavors fleet flight float floating floor flow flows flush folder folders follow followed follower followers following follows font
fonts footer for forbidden force forced forecast foreground foreign forename fork forks form format formats formatted formatting forms
formula forward forwarded forwarding forwards found founded four fqdn fraction fragment frame framerate frames framework fraud free
freight freq frequencies frequency frequent freshness friday friendly from front frontend fuel fulfilled fulfillment full fullname fully
function functions fund funding funds future gain gallery game gateway gateways gen gender general generate generated generation
generations generator generic genes genre genres geo geocode geocoding geographic geolocation geometry get gid gift git github gitlab
given global goal goals good goods google government gps gpu grace grade gradient gram grant granted grants granularity graph graphql
graphs gravatar greater green grid gross group grouped grouping groupings groups growth gte gtin guarantee guaranteed guest guests guid
guidance guide gzip half hand handle handler handlers handles handling hard hardware has hash hashes hashtag hashtags have head header
headers heading headline health healthcare healthcheck healthy heartbeat heating height help hex hidden hide hierarchical hierarchy high
highest highlight highlighted highlights hint hints hire histogram historic historical histories history hit hits hls hmac hobareg hold
holder holders holding holds holiday home homepage hook hooks hops horizontal host hosted hosting hostname hostnames hosts hotels hour
hourly hours house household href html http https hub human humidity iana iata iban icao iccid icmp icon icons id id1 id2 ideal
idempotency ident identification identifier identifiers identities identity idle idp ids if ignore ignored image images imdb imei img
immediate immediately immutable impact impacted impersonation implementation implicit import importance important imported imports
impression impressions in inactive inactivity inbound inbox incident incidents incl include included includes including inclusion
inclusive income incoming incompatible incomplete incorporation increase increment incremental independent index indexed indexes indexing
indicator indicators indices individual individuals industries industry info information informational infos infrastructure ingest
ingestion ingredients ingress inherit inheritance inherited init initial initialization initialize initials initiate initiated initiation
initiator inline inner input inputs inquiry ins insecure insensitive insert inserted insight insights inspection instagram install
installation installations installed installer installment installments instance instances instant institution institutions instructed
instruction instructions instrument insufficient insurance insured int integer integration integrations integrity intelligence intended
intent intents interaction interactions interactive interest interests interface interfaces interior intermediate internal international
interpolation intersection interval intervals into intro introduction invalid invalidate invalidation inventories inventory inverted
investment invisible invitation invitations invite invited invitee invites invocation invocations invoice invoiced invoices invoicing ios
ip ipam ips ipv4 ipv6 is isbn isin iso iso2 iso3 isolation isp isrc issuance issue issued issuer issuers issues issuing item items
iteration iterations itinerary itunes java javascript jira jitter job jobs join joined joint journal journals json jurisdiction
justification jwks jws jwt keep kernel key keys keyword keywords kid kills kind knowledge known kubernetes kyc lab label labels labor lag
landing landscape lang language languages large largest last last4 lastname lat late latencies latency later latest latitude launch layer
layers layout ldap lead leaderboards leads leaf learning lease least leave leaving ledger left leg legacy legal legs len length less
letter level level1 level2 level3 levels liabilities liability libraries library licence license licensed licenses licensing life
lifecycle lifetime light like liked likes limit limited limits line line1 line2 line3 line4 linear lines link linked linkedin links linux
list listed listen listener listeners listing listings lists live liveness lng load loan loans loc local locale locales locality
localizable localization localized location locations locator lock locked locking lockout log logged logging logic logical login logins
logo logon logos logout logs lon long longest longitude lookup lookups loop loss losses lost lot low lower lowest loyalty lte lyrics mac
machine machines macs made magnitude mail mailbox mailer mailing mails main maintainer maintenance major make male malware manage managed
management manager managers mandate mandatory manifest manifests manual manually manufacture manufacturer manufacturers many map mapped
mapper mapping mappings maps margin margins marital mark markdown marked marker markers market marketing marketplace markets marks markup
mask masked mass master mastercard match matched matcher matches matching material materials math maturity max maximum mbid mcc md5 me
mean means measure measured measurement measurements measures mechanism media median medium meet meetings mem member members membership
memberships memento memo memory mention mentioned mentions menu merchant merchants merge merged mesh message messages messaging met meta
metadata meter meters method methods metric metrics mfa microsoft mid middle migrate migrated migration migrations mileage miles milestone
milestones millis milliseconds mime mimetype min minimum minor mins minute minutes misc miscellaneous mismatch miss missed missing mit
mixed mms mnc mobile mobility modal mode model models moderate moderated moderation moderator moderators modes modification modifications
modified modifier modifiers modify module modules monday money monitor monitored monitoring monitors month monthly months more most mount
mounts move moved movement movie movies moving mqtt ms msg msisdn mtu multi multicast multiple multiplier municipality music must mutation
mute muted my mysql name name1 name2 named names nameservers namespace namespaces naming nano narrative national nationality native nav
navigation near nearby nearest need needed needs negate negative negotiate neighbor neighborhood neighbors nel nested net netmask network
networking networks neutral new newer newest news newsletter next nfc nickname no node nodes noise nominal non nonce none norm normal
normalize normalized not note notes notice notification notifications notified notifier notify now null nullable nulls num number numbers
numeric nutrition oauth oauth2 object objective objects observation observations observed obsolete occupancy occupation occupied occurred
occurrence occurrences ocp ocr odds oem of off offer offered offering offerings offers office official offline offset offsets oid oidc ok
old oldest on onboarded onboarding once one ongoing online only op opacity open openapi opened opener openid opening opens operand
operating operation operational operations operator operators opportunities opportunity opt opted optimization optimize optimized option
optional options opts or orbit order orderby ordered ordering orders ordinal org organisation organisations organization organizational
organizations organizer orgs orientation orig origin original originating origination originator origins os oscore oslc other others otp
out outbound outcome outcomes outdated outer outgoing outlet outlier output outputs outside outstanding over overage overall overdraft
overdue overflow overhead overlap overlay overridden override overrides overtime overview overwrite own owned owner owners ownership pack
package packaged packages packaging packet packets packs padding page paged pager pages pagesize pagination paging paid pair pairing pairs
pan panel panels paragraph parallel parallelism param parameter parameters params parent parents parking parse parsed parser part partial
partially participant participants participation parties partition partner partners partnership parts party pass passcode passed passenger
passive passphrase passport passthrough password passwords past patch path paths pathway patient patients pattern patterns pause paused
pay payable payee payer paying payload payloads payment payments payout payouts paypal payroll pct pdf peak peer peers pem penalty pending
pension people per percent percentage percentages percentile percentiles perform performance performed period periodic periods perm
permalink permanent permission permissions permit permitted persist persisted persistence persistent person personal personalization
persons phase phases phone phone2 phones photo photos phrase physical pick picker pickup picture pictures pid pids pin ping pinned pins
pipeline pipelines pivot pixel place placed placeholder placement places plain plan planned plans plate platform platforms play playable
playback played player players playlist playlists plays plot plugin plugins plus png po pod podcast podcasts pods point pointer points
policies policy political poll polling polls poly polygon pool pools pop popular popularity populate population port portal portfolio
portfolios portrait ports pos position positions positive possible post postal postcode posted poster posting posts potential power pre
precision predefined predicate predict predicted prediction predictions prefer preference preferences preferred prefix prefixes prefs
premise premium prep prepaid preparation prepare prepared presence present presentation preserve preset pretty prev prevent prevention
preview previews previous previously price prices pricing primary principal principals print printed prior priorities priority privacy
private privilege privileged privileges pro probability probe problem problems process processed processes processing processor processors
prod product production productivity products profanity professional profile profiles profit program programs progress project projected
projection projects promo promote promoted promotion promotional promotions prompt prompts proof propagation properties property proposal
proposals proposed proprietary protected protection protein protocol protocols provided provider providers province provision provisioned
provisioning proximity proxy psd2 pub public publication publications publish published publisher publishers publishing pull pulse
purchase purchased purchases purchasing purge purpose push pushed put qos qr qty qualified qualifier quality quantity quarter queries
query question questionnaire questions queue queued queues quick quiet quota quotas quote quoted quotes race radio radius raised ramp
random range ranges rank ranking ranks rate ratelimit rates rating ratings ratio raw reach reachability reachable reached reaction
reactions read readable readiness readme readonly ready real realm realtime rear reason reasons reassign rebate reboot recaptcha receipt
receipts receivable receive received receiver receivers receiving recent recently recipe recipes recipient recipients recognition
recognize recognized recommend recommendation recommendations recommended reconciled reconciliation record recorded recording recordings
records recover recovered recovery rectangle recurrence recurring recursive red redacted redeem redeemed redemption redemptions redirect
redirection redirects redis reduce reduced reduction redundant ref reference referenced references referer referral referred referrer
refresh refreshed refs refund refundable refunded refunds reg regenerate regex regexp region regional regions register registered
registrant registrar registration registrations registries registry regular regulatory reimbursement reindex reject rejected rejection rel
related relation relations relationship relationships relative relay release released releases relevance relevant reload remainder
remaining remarks remediation reminder reminders remote removal remove removed rename renamed render rendered renderer rendering renew
renewal rent rental reopen reorder rep repayment repeat repeats replace replaced replacement replay replica replicas replication replied
replies reply repo report reported reporter reporting reports repos repositories repository repr representation representative reputation
request requested requester requestor requests require required requirement requirements requires requisition rerun res reseller resend
reservation reservations reserved reset residential resize resolution resolve resolved resource resources resp responded response
responses responsible responsive rest restart restore restored restrict restricted restriction restrictions result results resume retail
retain retained retention retries retrieval retrieve retry retryable return returned returns reuse rev revenue reversal reverse reversed
revert review reviewed reviewer reviewers reviews revision revisions revocation revoke revoked reward rewards rewrite right rights risk
roaming role roles roll rollback rollout room rooms root roster rotate rotation round rounding route router routes routing row rows rsa
rss rssi rule rules run running runs runtime runtimes safe safety salary sale sales salesforce salt salutation same saml sample samples
sampling sandbox satisfaction saturday save saved saving savings scale scaled scaling scan scanned scanning scans scenario scenarios
schedule scheduled scheduler schedules scheduling schema schemas scheme schemes school schools scope scoped scopes score scores scoring
screen screens screenshot screenshots script scripts sdk search searchable searched searches season seasonality seasons seat seating seats
sec second secondary seconds secret secrets secs section sections sector secure secured security seed seen segment segments select
selectable selected selection selections selective selector selectors self selfie sell seller sellers selling send sender senders sending
sense sensitive sensitivity sensor sent sentence sentences sentiment sentiments seo sepa separate separately separator seq sequence serial
serialized series serve served server serverless servers service services serving session sessions set sets setting settings settled
settlement settlements setup severities severity sex sha sha1 sha256 shape share shared shareholder shares sharing sheet sheets shift ship
shipment shipments shipped shipping shopping short shortname should show shown shows shutdown sid side sidebar sig sign signal signals
signature signatures signed signer significant signin signing signup sim similar similarity simple simplified simulate simulation since
single sink sip site sites size sizes skew skill skills skip skipped sku skus skype slack slice slides slot slots slug small smart sms
smtp snap snapshot snapshots snippet snippets snmp soap social socket soft software sold solution solutions sort sortable sorting sound
source sources space spaces spam span spatial spec special species specific specification specifications specified specs speech speed
spell spelling spend spending spent split splits sponsor sponsors spotify sql square squares src ssh ssid ssl ssn sso stable stack stacks
stacktrace staff stage stages staging stale stamp standalone standard standards standing star starred stars start startdate started
starting starts startup stat state statement statements states static station stations statistical statistics stats status statuses
statutory stay std stderr stdout step steps sticker stickers sticky still stock stop stopped stops storage store stored stores str
strategies strategy stream streams street street1 street2 strength strict string strings stripe structure structured structures study
style styles sub subaccount subaccounts subcategories subcategory subclass subdivision subdomain subject subjects submission submissions
submit submitted subnet subnets subscribe subscribed subscriber subscribers subscription subscriptions subset substitutions subtask
subtitle subtitles subtotal subtype succeed succeeded success successes successful suffix suggest suggested suggestion suggestions suite
sum summaries summarize summary sun sunday sunset super supervisor supplement supplemental supplementary supplied supplier supply support
supported supporting supports suppress surcharge surface surname survey surveys suspend suspended suspension suspicious svc svg swagger
swap swipe switch symbol symbolic symbols symlink sync synced synchronization synchronize synchronous syncing synonym synonyms synopsis
syntax syslog system systems tab table tables tag tagged tagging tagline tags take taken target targets tariff task tasks tax taxable
taxation taxes taxi taxonomy tcn tcp teachers team teams technical technology telemetry telephone telephony temp temperature template
templated templates temporary tenancy tenant tenants term terminal terminate terminated termination terms territory tertiary test tested
tests text text2 texts textual than the theme themes third this thread threads threat three threshold thresholds throttle throttling
through throughput thumb thumbnail thumbnails thumbprint thursday ticker ticket ticketing tickets ticks tier tiers tile tiles till time
timed timeframe timeline timeout timeouts timer timers times timeseries timespan timestamp timestamps timetable timezone timezones timing
timings tip tips title titles tld tls to today toggle token tokenization tokenized tokens tolerance toll tone took tool tools tooltip top
topic topics topology tos total totals totp tour trace traceparent traces tracestate tracing track tracked tracker tracking tracks trade
trading traffic trail trailer train trained training traits tran trans transaction transactional transactions transcode transcript
transcription transfer transferred transfers transform transformation transformations transforms transient transit transition transitions
translate translated translation translations transmission transparency transparent transport travel treatment tree trend trending trends
trial tries trigger triggered triggers trim trip troubleshooting true truncate truncated trust trusted truststore try ts ttl tube tuesday
tune tunnel turn turnover tweet twitter two txn txt type typename types udid udp ui uid uids unarchive unassign unassigned unauthorized
unavailable unblock unconfirmed undefined under undo unencoded unexpected unhealthy unicode uninstall uninstalled unique unit units
universal unix unknown unlimited unlink unlock unmanaged unmatched unmodified unmute unprocessed unpublish unpublished unread unrecognized
unregister unregistered unsafe unset unstructured unsubscribe unsubscribed unsupported untagged until unused uom up upc upcoming updatable
update updated updater updates upgrade upgraded upgrades upload uploaded uploader uploads upper uppercase upsert upstream uptime urgency
uri uris url urls us usable usage usages usd use used user userid userinfo username usernames users uses using utc util utility
utilization uuid uuids v1 v2 v3 v4 val valid validate validated validating validation validations validator validity valuation value
values vanity var variable variables variance variant variants variation variations vars vary vat vault vcenter vcpus vector vectors
vegetarian vehicle vehicles vendor vendors venue venues verb verbose verification verifications verified verifier verify version versioned
versioning versions vertical via video videos view viewed viewer viewers viewing views violated violation violations virtual
virtualization visibility visible visit visits vlan vlans vocabulary voice void voided voip voltage volume volumes vote voted voter votes
voting voucher vpn vulnerabilities vulnerability vulnerable wages wait waiting wake walk wall wallet wallets want warehouse warehouses
warm warn warning warnings was watch watched watchers watching watchlist water watermark way weak web webhook webhooks website websites
wednesday week weekday weekly weeks weight weighted weights welcome well what whatsapp when where white whitelist whitelisted whitespace
who wide width wifi wiki wikipedia will win wind window windows winning wins wire with withdrawal withdrawn within without witness word
words work worker workers workflow workflows working workload works workspace workspaces wrap wrapping writable write www x509 xml
xmlhttprequest xsrf yaml year yearly years yield your youtube zero zip zipcode zone zones zoom
`;

/** In small letters, some with a number at their end, such as `line1`. */
export const ORDINARY_WORDS = new Set(LIST.trim().split(/\s+/u));

const WORD = /[A-Z]+(?![a-z])\d*|[A-Z]?[a-z]+\d*/gu;
// "assetIDs" is "asset" and "IDs".
const PLURAL = /(?<first>[A-Z])(?<rest>[A-Z]+)s(?![a-z])/gu;
// The words of a name, each written as 0, and the signs that can join them.
const JOINED = /^[$@]?_{0,2}0(?:[-_.]?0)*$/u;
// Twelve ordinary words can be somebody's passphrase.
const MAX_WORDS = 6;

/** True for a name that says nothing about a person or a site, because each of its words stands in the names of many of them. */
export const isOrdinary = (name: string): boolean => {
  const plain = name
    .replace(/^x-/iu, "")
    .replaceAll("OAuth", "Oauth")
    .replaceAll(
      PLURAL,
      (_, first: string, rest: string) => `${first}${rest.toLowerCase()}s`
    );
  const words = plain.match(WORD) ?? [];
  return (
    words.length <= MAX_WORDS &&
    JOINED.test(plain.replaceAll(WORD, "0")) &&
    words.every((word) => ORDINARY_WORDS.has(word.toLowerCase()))
  );
};
