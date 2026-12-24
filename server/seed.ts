import { getDb, makeClozeSentence } from './db.js';
import { tagWordPatterns, TAGGER_VERSION } from '../shared/patterns.js';
import { classifyOrigin } from '../shared/origin.js';
import { computeInitialWordRating, estimateIrregularity } from '../shared/irregularity.js';
import type { OriginFamily } from '../shared/types.js';

interface StarterEntry {
  word: string;
  pos: string;
  def: string;
  ex: string;
  ipa: string;
  origin: OriginFamily;
  chain: string[];
  zipf: number;
  variants?: string[];
  form?: 'stem' | 'inflected' | 'phrase';
}

// High-value starter trap words spanning easy -> spelling bee difficulty,
// every major surface_origin, homophones, UK variants, and inflections.
const STARTER_WORDS: StarterEntry[] = [
  // Everyday high-frequency traps
  { word: 'separate', pos: 'adj', def: 'Forming or viewed as a unit apart or by itself.', ex: 'Keep the dry and wet ingredients in separate bowls.', ipa: '/ˈsɛp.ə.ɹət/', origin: 'Latin', chain: ['la'], zipf: 5.0 },
  { word: 'definitely', pos: 'adv', def: 'Without doubt; certainly.', ex: 'We are definitely leaving before dawn tomorrow.', ipa: '/ˈdɛf.ɪ.nət.li/', origin: 'Latin', chain: ['la'], zipf: 5.1 },
  { word: 'necessary', pos: 'adj', def: 'Required to be done, achieved, or present.', ex: 'Bring only the necessary equipment on the hike.', ipa: '/ˈnɛs.əˌsɛɹ.i/', origin: 'Latin', chain: ['fr', 'la'], zipf: 5.3 },
  { word: 'receive', pos: 'verb', def: 'Be given, presented with, or paid something.', ex: 'You should receive the confirmation email shortly.', ipa: '/ɹɪˈsiv/', origin: 'French', chain: ['fr', 'la'], zipf: 5.2 },
  { word: 'believe', pos: 'verb', def: 'Accept that something is true, especially without proof.', ex: 'I still cannot believe how quickly the year passed.', ipa: '/bɪˈliv/', origin: 'Old English', chain: ['ang'], zipf: 5.6 },
  { word: 'calendar', pos: 'noun', def: 'A chart or system showing the days, weeks, and months of a year.', ex: 'Mark the deadline on your calendar right away.', ipa: '/ˈkæl.ən.dɚ/', origin: 'Latin', chain: ['fr', 'la'], zipf: 4.6 },
  { word: 'weird', pos: 'adj', def: 'Suggesting something supernatural; uncanny or strange.', ex: 'There was a weird hum coming from the basement.', ipa: '/wɪɹd/', origin: 'Old English', chain: ['ang'], zipf: 4.9 },
  { word: 'neighbor', pos: 'noun', def: 'A person living next door to or very near the speaker.', ex: 'Our neighbor dropped off fresh tomatoes this morning.', ipa: '/ˈneɪ.bɚ/', origin: 'Old English', chain: ['ang'], zipf: 4.6, variants: ['neighbour'] },
  { word: 'color', pos: 'noun', def: 'The property possessed by an object producing visual sensations.', ex: 'They painted the hallway a warmer color.', ipa: '/ˈkʌl.ɚ/', origin: 'French', chain: ['fr', 'la'], zipf: 5.4, variants: ['colour'] },
  { word: 'canceled', pos: 'verb', def: 'Decided or announced that a planned event will not take place.', ex: 'The afternoon flight was canceled because of fog.', ipa: '/ˈkæn.səld/', origin: 'French', chain: ['fr', 'la'], zipf: 4.5, variants: ['cancelled'], form: 'inflected' },
  { word: 'judgment', pos: 'noun', def: 'The ability to make considered decisions or sensible conclusions.', ex: 'I trust your judgment on how to handle the client.', ipa: '/ˈdʒʌdʒ.mənt/', origin: 'French', chain: ['fr', 'la'], zipf: 4.6, variants: ['judgement'] },
  { word: 'maintenance', pos: 'noun', def: 'The process of preserving a condition or situation.', ex: 'Routine maintenance keeps the generator reliable.', ipa: '/ˈmeɪn.tə.nəns/', origin: 'French', chain: ['fr', 'la'], zipf: 4.6 },
  { word: 'beginning', pos: 'noun', def: 'The point in time or space at which something starts.', ex: 'Start at the beginning of the chapter.', ipa: '/bɪˈɡɪn.ɪŋ/', origin: 'Old English', chain: ['ang'], zipf: 5.4, form: 'inflected' },
  { word: 'referred', pos: 'verb', def: 'Mentioned or alluded to; directed to a source.', ex: 'The doctor referred him to a specialist.', ipa: '/ɹɪˈfɝd/', origin: 'French', chain: ['fr', 'la'], zipf: 4.5, form: 'inflected' },
  { word: 'noticeable', pos: 'adj', def: 'Easily seen or noticed; clear or apparent.', ex: 'There was a noticeable drop in temperature after sunset.', ipa: '/ˈnoʊ.tɪ.sə.bəl/', origin: 'French', chain: ['fr', 'la'], zipf: 4.2, form: 'inflected' },
  { word: 'courageous', pos: 'adj', def: 'Not deterred by danger or pain; brave.', ex: 'It was a courageous decision to speak up first.', ipa: '/kəˈɹeɪ.dʒəs/', origin: 'French', chain: ['fr', 'la'], zipf: 4.0 },
  { word: 'receipt', pos: 'noun', def: 'A written acknowledgment that money or goods were received.', ex: 'Keep the receipt in case you need a refund.', ipa: '/ɹɪˈsit/', origin: 'French', chain: ['fr', 'la'], zipf: 4.3 },
  { word: 'subtle', pos: 'adj', def: 'So delicate or precise as to be difficult to analyze or describe.', ex: 'The soup has a subtle hint of nutmeg.', ipa: '/ˈsʌt.əl/', origin: 'French', chain: ['fr', 'la'], zipf: 4.6 },
  { word: 'debt', pos: 'noun', def: 'Something, typically money, that is owed or due.', ex: 'They paid off the debt two years early.', ipa: '/dɛt/', origin: 'French', chain: ['fr', 'la'], zipf: 4.9 },
  { word: 'castle', pos: 'noun', def: 'A large fortified building from the medieval period.', ex: 'The stone castle overlooks the entire valley.', ipa: '/ˈkæs.əl/', origin: 'French', chain: ['fr', 'la'], zipf: 4.6 },
  { word: 'mortgage', pos: 'noun', def: 'A legal agreement securing a loan with real property.', ex: 'Lower rates made refinancing the mortgage worthwhile.', ipa: '/ˈmɔɹ.ɡɪdʒ/', origin: 'French', chain: ['fr'], zipf: 4.5 },

  // Doubling & Latin assimilated prefix traps
  { word: 'accommodate', pos: 'verb', def: 'Provide lodging or sufficient space for; fit in with.', ex: 'The conference room can accommodate forty guests.', ipa: '/əˈkɑː.mə.deɪt/', origin: 'Latin', chain: ['la'], zipf: 4.3 },
  { word: 'embarrass', pos: 'verb', def: 'Cause someone to feel awkward, self-conscious, or ashamed.', ex: 'Please do not embarrass me in front of the team.', ipa: '/ɪmˈbæɹ.əs/', origin: 'French', chain: ['fr', 'es'], zipf: 3.9 },
  { word: 'embarrassing', pos: 'adj', def: 'Causing embarrassment or awkwardness.', ex: 'Forgetting his name was an embarrassing moment.', ipa: '/ɪmˈbæɹ.ə.sɪŋ/', origin: 'French', chain: ['fr', 'es'], zipf: 4.5, form: 'inflected' },
  { word: 'occurrence', pos: 'noun', def: 'An incident or event; the fact of something existing.', ex: 'Power outages are a rare occurrence in this neighborhood.', ipa: '/əˈkɝ.əns/', origin: 'Latin', chain: ['la'], zipf: 4.1, form: 'inflected' },
  { word: 'millennium', pos: 'noun', def: 'A period of a thousand years.', ex: 'The manuscript survived for over a millennium.', ipa: '/mɪˈlɛn.i.əm/', origin: 'Latin', chain: ['la'], zipf: 4.0 },
  { word: 'committee', pos: 'noun', def: 'A group of people appointed for a specific function.', ex: 'The budget committee meets every Tuesday afternoon.', ipa: '/kəˈmɪt.i/', origin: 'French', chain: ['fr', 'la'], zipf: 4.9 },
  { word: 'parallel', pos: 'adj', def: 'Side by side and having the same distance continuously between them.', ex: 'Two parallel tracks run along the ridge.', ipa: '/ˈpæɹ.ə.lɛl/', origin: 'Greek', chain: ['fr', 'la', 'grc'], zipf: 4.6 },
  { word: 'harass', pos: 'verb', def: 'Subject to aggressive pressure or intimidation.', ex: 'The policy forbids anyone to harass coworkers.', ipa: '/həˈɹæs/', origin: 'French', chain: ['fr'], zipf: 3.7 },
  { word: 'inoculate', pos: 'verb', def: 'Treat with a vaccine to produce immunity against a disease.', ex: 'Clinics moved quickly to inoculate the vulnerable population.', ipa: '/ɪˈnɑː.kjə.leɪt/', origin: 'Latin', chain: ['la'], zipf: 3.2 },
  { word: 'exaggerate', pos: 'verb', def: 'Represent something as larger, better, or worse than it really is.', ex: 'He tends to exaggerate the size of the waves.', ipa: '/ɪɡˈzædʒ.ə.ɹeɪt/', origin: 'Latin', chain: ['la'], zipf: 3.9 },
  { word: 'dilemma', pos: 'noun', def: 'A situation in which a difficult choice must be made.', ex: 'She faced a tough dilemma between speed and accuracy.', ipa: '/dɪˈlɛm.ə/', origin: 'Greek', chain: ['la', 'grc'], zipf: 4.3 },
  { word: 'broccoli', pos: 'noun', def: 'A cultivated variety of cabbage with green flower heads.', ex: 'Roast the broccoli until the edges turn crisp.', ipa: '/ˈbɹɑː.kə.li/', origin: 'Italian', chain: ['it', 'la'], zipf: 4.0 },
  { word: 'recommend', pos: 'verb', def: 'Put forward someone or something with approval.', ex: 'Which book would you recommend for a long flight?', ipa: '/ˌɹɛk.əˈmɛnd/', origin: 'Latin', chain: ['la'], zipf: 4.9 },
  { word: 'apparent', pos: 'adj', def: 'Clearly visible or understood; obvious.', ex: 'The cause of the leak was immediately apparent.', ipa: '/əˈpæɹ.ənt/', origin: 'French', chain: ['fr', 'la'], zipf: 4.7 },
  { word: 'consensus', pos: 'noun', def: 'General agreement among a group.', ex: 'The panel reached a consensus after three hours.', ipa: '/kənˈsɛn.səs/', origin: 'Latin', chain: ['la'], zipf: 4.4 },
  { word: 'supersede', pos: 'verb', def: 'Take the place of a person or thing previously in authority.', ex: 'The updated rules supersede last year’s handbook.', ipa: '/ˌsu.pɚˈsid/', origin: 'Latin', chain: ['fr', 'la'], zipf: 3.4 },
  { word: 'precede', pos: 'verb', def: 'Come before something in time, order, or position.', ex: 'A brief silence should precede the final movement.', ipa: '/pɹɪˈsid/', origin: 'French', chain: ['fr', 'la'], zipf: 3.8 },
  { word: 'exceed', pos: 'verb', def: 'Be greater in number or size than a quantity or limit.', ex: 'Do not exceed the posted weight limit on the bridge.', ipa: '/ɪkˈsid/', origin: 'French', chain: ['fr', 'la'], zipf: 4.3 },

  // Suffixes: -able/-ible, -ant/-ent, -cious/-tious, -ary/-ery/-ory
  { word: 'visible', pos: 'adj', def: 'Able to be seen.', ex: 'The comet was faintly visible before sunrise.', ipa: '/ˈvɪz.ə.bəl/', origin: 'French', chain: ['fr', 'la'], zipf: 4.8 },
  { word: 'indispensable', pos: 'adj', def: 'Absolutely necessary.', ex: 'A good multimeter is indispensable for electronics repair.', ipa: '/ˌɪn.dɪˈspɛn.sə.bəl/', origin: 'Latin', chain: ['la'], zipf: 3.9 },
  { word: 'persistent', pos: 'adj', def: 'Continuing firmly in spite of difficulty or opposition.', ex: 'Persistent rain delayed the match until evening.', ipa: '/pɚˈsɪs.tənt/', origin: 'Latin', chain: ['la'], zipf: 4.2 },
  { word: 'independent', pos: 'adj', def: 'Free from outside control; not depending on another.', ex: 'An independent audit confirmed the financial report.', ipa: '/ˌɪn.dɪˈpɛn.dənt/', origin: 'Latin', chain: ['la'], zipf: 5.0 },
  { word: 'conscience', pos: 'noun', def: 'An inner feeling acting as a guide to rightness of behavior.', ex: 'His conscience would not let him stay quiet.', ipa: '/ˈkɑːn.ʃəns/', origin: 'French', chain: ['fr', 'la'], zipf: 4.3 },
  { word: 'conscientious', pos: 'adj', def: 'Wishing to do one’s work or duty well and thoroughly.', ex: 'She is a conscientious editor who catches every nuance.', ipa: '/ˌkɑːn.ʃiˈɛn.ʃəs/', origin: 'French', chain: ['fr', 'la'], zipf: 3.7 },
  { word: 'ambitious', pos: 'adj', def: 'Having or showing a strong desire to succeed.', ex: 'They set an ambitious timeline for the launch.', ipa: '/æmˈbɪʃ.əs/', origin: 'French', chain: ['fr', 'la'], zipf: 4.4 },
  { word: 'capricious', pos: 'adj', def: 'Given to sudden and unaccountable changes of mood or behavior.', ex: 'Spring weather along the coast is famously capricious.', ipa: '/kəˈpɹɪʃ.əs/', origin: 'French', chain: ['fr', 'it'], zipf: 3.1 },
  { word: 'miscellaneous', pos: 'adj', def: 'Of various types or from different sources.', ex: 'The drawer was full of miscellaneous cables and adapters.', ipa: '/ˌmɪs.əˈleɪ.ni.əs/', origin: 'Latin', chain: ['la'], zipf: 3.8 },
  { word: 'auxiliary', pos: 'adj', def: 'Providing supplementary or additional help and support.', ex: 'The ship switched to its auxiliary generator.', ipa: '/ɔɡˈzɪl.jə.ɹi/', origin: 'Latin', chain: ['la'], zipf: 3.7 },
  { word: 'cemetery', pos: 'noun', def: 'A burial ground, especially one not in a churchyard.', ex: 'Old oaks shaded the quiet cemetery.', ipa: '/ˈsɛm.əˌtɛɹ.i/', origin: 'French', chain: ['fr', 'la', 'grc'], zipf: 4.3 },
  { word: 'stationery', pos: 'noun', def: 'Writing paper and office supplies.', ex: 'She picked out thick cream stationery for the letters.', ipa: '/ˈsteɪ.ʃəˌnɛɹ.i/', origin: 'Latin', chain: ['la'], zipf: 3.4 },
  { word: 'stationary', pos: 'adj', def: 'Not moving or not intended to be moved.', ex: 'The bike remained stationary on the indoor trainer.', ipa: '/ˈsteɪ.ʃəˌnɛɹ.i/', origin: 'Latin', chain: ['la'], zipf: 3.9 },
  { word: 'principle', pos: 'noun', def: 'A fundamental truth or proposition guiding behavior.', ex: 'He refused to compromise on a core principle.', ipa: '/ˈpɹɪn.sə.pəl/', origin: 'French', chain: ['fr', 'la'], zipf: 4.7 },
  { word: 'principal', pos: 'adj', def: 'First in order of importance; head of a school.', ex: 'Cost was the principal reason we delayed the build.', ipa: '/ˈpɹɪn.sə.pəl/', origin: 'French', chain: ['fr', 'la'], zipf: 4.6 },
  { word: 'discrete', pos: 'adj', def: 'Individually separate and distinct.', ex: 'The workflow is split into four discrete stages.', ipa: '/dɪˈskɹit/', origin: 'Latin', chain: ['la'], zipf: 4.0 },
  { word: 'discreet', pos: 'adj', def: 'Careful and circumspect to avoid causing offense or attention.', ex: 'Thank you for handling the inquiry in a discreet manner.', ipa: '/dɪˈskɹit/', origin: 'French', chain: ['fr', 'la'], zipf: 3.8 },

  // Greek roots (ph, ch=/k/, rh, ps/mn/pn, y)
  { word: 'rhythm', pos: 'noun', def: 'A strong, regular, repeated pattern of movement or sound.', ex: 'The drummer locked into a crisp steady rhythm.', ipa: '/ˈɹɪð.əm/', origin: 'Greek', chain: ['la', 'grc'], zipf: 4.6 },
  { word: 'mnemonic', pos: 'noun', def: 'A device such as a pattern of letters aiding memory.', ex: 'Use a quick mnemonic to remember the order of planets.', ipa: '/nɪˈmɑː.nɪk/', origin: 'Greek', chain: ['grc'], zipf: 3.3 },
  { word: 'pneumonia', pos: 'noun', def: 'Lung inflammation caused by bacterial or viral infection.', ex: 'He recovered slowly after a bout of pneumonia.', ipa: '/nuˈmoʊ.njə/', origin: 'Greek', chain: ['grc'], zipf: 3.9 },
  { word: 'psychology', pos: 'noun', def: 'The scientific study of the human mind and its functions.', ex: 'She studied cognitive psychology in college.', ipa: '/saɪˈkɑː.lə.dʒi/', origin: 'Greek', chain: ['la', 'grc'], zipf: 4.8 },
  { word: 'architect', pos: 'noun', def: 'A person who designs buildings and supervises their construction.', ex: 'The architect aligned the skylight with the courtyard.', ipa: '/ˈɑːɹ.kɪ.tɛkt/', origin: 'Greek', chain: ['fr', 'la', 'grc'], zipf: 4.4 },
  { word: 'phenomenon', pos: 'noun', def: 'A fact or situation observed to exist or happen.', ex: 'The aurora is a breathtaking optical phenomenon.', ipa: '/fəˈnɑː.mə.nɑːn/', origin: 'Greek', chain: ['la', 'grc'], zipf: 4.5 },
  { word: 'hemorrhage', pos: 'noun', def: 'An escape of blood from a ruptured blood vessel.', ex: 'Surgeons acted rapidly to control the hemorrhage.', ipa: '/ˈhɛm.ɚ.ɪdʒ/', origin: 'Greek', chain: ['la', 'grc'], zipf: 3.5, variants: ['haemorrhage'] },
  { word: 'epitome', pos: 'noun', def: 'A person or thing that is a perfect example of a quality.', ex: 'That bridge is the epitome of clean engineering.', ipa: '/ɪˈpɪt.ə.mi/', origin: 'Greek', chain: ['la', 'grc'], zipf: 3.8 },
  { word: 'hyperbole', pos: 'noun', def: 'Exaggerated statements not meant to be taken literally.', ex: 'Saying it rained forever was obvious hyperbole.', ipa: '/haɪˈpɝ.bə.li/', origin: 'Greek', chain: ['la', 'grc'], zipf: 3.5 },
  { word: 'synecdoche', pos: 'noun', def: 'A figure of speech where a part represents the whole.', ex: 'Calling a car your wheels is an example of synecdoche.', ipa: '/sɪˈnɛk.də.ki/', origin: 'Greek', chain: ['la', 'grc'], zipf: 2.3 },
  { word: 'chthonic', pos: 'adj', def: 'Concerning, belonging to, or inhabiting the underworld.', ex: 'The myth describes chthonic spirits guarding the cavern.', ipa: '/ˈθɑː.nɪk/', origin: 'Greek', chain: ['grc'], zipf: 2.1 },
  { word: 'pseudonym', pos: 'noun', def: 'A fictitious name, especially one used by an author.', ex: 'She published her early essays under a pseudonym.', ipa: '/ˈsu.də.nɪm/', origin: 'Greek', chain: ['fr', 'grc'], zipf: 3.6 },
  { word: 'euphemism', pos: 'noun', def: 'A mild or indirect expression substituted for a harsh one.', ex: 'Letting someone go is a familiar corporate euphemism.', ipa: '/ˈju.fə.mɪz.əm/', origin: 'Greek', chain: ['grc'], zipf: 3.5 },
  { word: 'rhetoric', pos: 'noun', def: 'The art of effective or persuasive speaking or writing.', ex: 'Strip away the rhetoric and look at the numbers.', ipa: '/ˈɹɛt.ɚ.ɪk/', origin: 'Greek', chain: ['fr', 'la', 'grc'], zipf: 4.3 },
  { word: 'chrysanthemum', pos: 'noun', def: 'A garden plant of the daisy family with brightly colored flowers.', ex: 'A pot of white chrysanthemum brightened the porch.', ipa: '/kɹɪˈsæn.θə.məm/', origin: 'Greek', chain: ['la', 'grc'], zipf: 3.0 },
  { word: 'sacrilegious', pos: 'adj', def: 'Involving or committing violation of what is sacred.', ex: 'Some critics called the bold remake sacrilegious.', ipa: '/ˌsæk.ɹəˈlɪdʒ.əs/', origin: 'Latin', chain: ['la'], zipf: 3.0 },
  { word: 'pharaoh', pos: 'noun', def: 'A ruler in ancient Egypt.', ex: 'The tomb was built for a young pharaoh.', ipa: '/ˈfɛɹ.oʊ/', origin: 'Greek', chain: ['la', 'grc'], zipf: 3.9 },

  // French borrowings (ch=/ʃ/, -que, -eur, -ette, -oir, -eau, silent endings)
  { word: 'entrepreneur', pos: 'noun', def: 'A person who organizes and operates a business.', ex: 'The young entrepreneur bootstrapped the software studio.', ipa: '/ˌɑːn.tɹə.pɹəˈnɝ/', origin: 'French', chain: ['fr'], zipf: 4.3 },
  { word: 'connoisseur', pos: 'noun', def: 'An expert judge in matters of taste.', ex: 'He is a connoisseur of vintage espresso machines.', ipa: '/ˌkɑː.nəˈsɝ/', origin: 'French', chain: ['fr'], zipf: 3.5 },
  { word: 'bureaucracy', pos: 'noun', def: 'A system of government with many complicated rules and offices.', ex: 'Reducing unnecessary bureaucracy sped up permits.', ipa: '/bjʊˈɹɑː.kɹə.si/', origin: 'French', chain: ['fr'], zipf: 4.1 },
  { word: 'bourgeoisie', pos: 'noun', def: 'The middle class, typically with reference to materialistic values.', ex: 'Nineteenth-century novels often satirized the bourgeoisie.', ipa: '/ˌbʊɹ.ʒwɑːˈzi/', origin: 'French', chain: ['fr'], zipf: 3.4 },
  { word: 'silhouette', pos: 'noun', def: 'The dark shape and outline of someone or something against light.', ex: 'The pine’s silhouette stood sharp against the dusk sky.', ipa: '/ˌsɪl.uˈɛt/', origin: 'French', chain: ['fr'], zipf: 4.0 },
  { word: 'chauffeur', pos: 'noun', def: 'A person employed to drive a private or hired car.', ex: 'The chauffeur waited beside the arrivals curb.', ipa: '/ˈʃoʊ.fɚ/', origin: 'French', chain: ['fr'], zipf: 3.7 },
  { word: 'brochure', pos: 'noun', def: 'A small book or magazine containing pictures and information.', ex: 'Pick up a trail brochure at the ranger station.', ipa: '/bɹoʊˈʃʊɹ/', origin: 'French', chain: ['fr'], zipf: 4.1 },
  { word: 'liaison', pos: 'noun', def: 'Communication or cooperation facilitating a close working relationship.', ex: 'She serves as the liaison between engineering and design.', ipa: '/liˈeɪ.zɑːn/', origin: 'French', chain: ['fr', 'la'], zipf: 3.9 },
  { word: 'queue', pos: 'noun', def: 'A line or sequence of people or items awaiting their turn.', ex: 'Background jobs wait in a persistent queue.', ipa: '/kju/', origin: 'French', chain: ['fr', 'la'], zipf: 4.5 },
  { word: 'acquiesce', pos: 'verb', def: 'Accept something reluctantly but without protest.', ex: 'He refused to acquiesce to the unreasonable demand.', ipa: '/ˌæk.wiˈɛs/', origin: 'French', chain: ['fr', 'la'], zipf: 3.0 },
  { word: 'repertoire', pos: 'noun', def: 'A stock of plays, songs, or skills a performer knows.', ex: 'She added two jazz standards to her repertoire.', ipa: '/ˈɹɛp.ɚ.twɑːɹ/', origin: 'French', chain: ['fr', 'la'], zipf: 4.0 },
  { word: 'maneuver', pos: 'noun', def: 'A movement or series of moves requiring skill and care.', ex: 'The pilot executed a smooth crosswind maneuver.', ipa: '/məˈnu.vɚ/', origin: 'French', chain: ['fr', 'la'], zipf: 4.0, variants: ['manoeuvre'] },
  { word: 'niche', pos: 'noun', def: 'A specialized market segment or comfortable suitable role.', ex: 'The app carved out a loyal niche among writers.', ipa: '/niʃ/', origin: 'French', chain: ['fr', 'la'], zipf: 4.3 },
  { word: 'chandelier', pos: 'noun', def: 'A decorative hanging light with branches for bulbs or candles.', ex: 'Dust sparkled beneath the brass chandelier.', ipa: '/ˌʃæn.dəˈlɪɹ/', origin: 'French', chain: ['fr', 'la'], zipf: 3.6 },
  { word: 'laissez-faire', pos: 'noun', def: 'A policy of minimal interference in the affairs of others.', ex: 'The studio adopted a laissez-faire approach to schedules.', ipa: '/ˌlɛs.eɪˈfɛɹ/', origin: 'French', chain: ['fr'], zipf: 3.1, form: 'phrase' },
  { word: 'vignette', pos: 'noun', def: 'A brief evocative description, account, or episode.', ex: 'Each chapter opens with a short vignette from winter.', ipa: '/vɪnˈjɛt/', origin: 'French', chain: ['fr'], zipf: 3.4 },

  // German / Italian / Spanish / Arabic / Japanese / Old English toughies
  { word: 'schadenfreude', pos: 'noun', def: 'Pleasure derived from another person’s misfortune.', ex: 'He tried not to feel a flicker of schadenfreude.', ipa: '/ˈʃɑː.dənˌfɹɔɪ.də/', origin: 'German', chain: ['de'], zipf: 3.2 },
  { word: 'zeitgeist', pos: 'noun', def: 'The defining spirit or mood of a particular period of history.', ex: 'The film effortlessly captured the zeitgeist of the decade.', ipa: '/ˈzaɪt.ɡaɪst/', origin: 'German', chain: ['de'], zipf: 3.4 },
  { word: 'doppelganger', pos: 'noun', def: 'An apparition or double of a living person.', ex: 'We spotted a striking doppelganger at the train station.', ipa: '/ˈdɑː.pəlˌɡæŋ.ɚ/', origin: 'German', chain: ['de'], zipf: 3.1 },
  { word: 'chiaroscuro', pos: 'noun', def: 'The treatment of strong light and shade in painting or film.', ex: 'The cinematographer used dramatic chiaroscuro in the alley scene.', ipa: '/ˌki.ɑː.ɹəˈskʊɹ.oʊ/', origin: 'Italian', chain: ['it', 'la'], zipf: 2.8 },
  { word: 'cappuccino', pos: 'noun', def: 'Espresso coffee topped with steamed and foamed milk.', ex: 'She ordered a dry cappuccino before the morning meeting.', ipa: '/ˌkæp.əˈtʃi.noʊ/', origin: 'Italian', chain: ['it'], zipf: 3.7 },
  { word: 'zucchini', pos: 'noun', def: 'A green summer squash with thin edible skin.', ex: 'Slice the zucchini thin before grilling it.', ipa: '/zuˈki.ni/', origin: 'Italian', chain: ['it'], zipf: 3.7 },
  { word: 'guerrilla', pos: 'noun', def: 'A member of a small independent group fighting irregular warfare.', ex: 'The memoir recounts a guerrilla campaign in the hills.', ipa: '/ɡəˈɹɪl.ə/', origin: 'Spanish', chain: ['es'], zipf: 3.7 },
  { word: 'bougainvillea', pos: 'noun', def: 'An ornamental climbing shrub with bright papery bracts.', ex: 'Crimson bougainvillea spilled over the stucco wall.', ipa: '/ˌbu.ɡənˈvɪl.i.ə/', origin: 'French', chain: ['fr'], zipf: 2.8 },
  { word: 'thorough', pos: 'adj', def: 'Complete with regard to every detail; not superficial.', ex: 'We ran a thorough check before releasing the build.', ipa: '/ˈθɝ.oʊ/', origin: 'Old English', chain: ['ang'], zipf: 4.5 },
  { word: 'draught', pos: 'noun', def: 'UK spelling variant of draft; a current of cool air.', ex: 'Close the latch so no cold draught slips under.', ipa: '/dɹæft/', origin: 'Old English', chain: ['ang'], zipf: 3.3, variants: ['draft'] },
  { word: 'knack', pos: 'noun', def: 'An acquired or natural skill at performing a task.', ex: 'She has a real knack for simplifying messy specs.', ipa: '/næk/', origin: 'Old English', chain: ['ang'], zipf: 3.9 },
  { word: 'wrench', pos: 'noun', def: 'A tool used for gripping and turning nuts and bolts.', ex: 'Pass me the adjustable wrench from the top tray.', ipa: '/ɹɛntʃ/', origin: 'Old English', chain: ['ang'], zipf: 4.0 },
  { word: 'algorithm', pos: 'noun', def: 'A step-by-step procedure for solving a problem or computation.', ex: 'The scheduling algorithm prioritizes overdue weak patterns.', ipa: '/ˈæl.ɡəˌɹɪð.əm/', origin: 'Arabic', chain: ['la', 'ar'], zipf: 4.6 },
  { word: 'origami', pos: 'noun', def: 'The Japanese art of folding paper into decorative shapes.', ex: 'He folded a tiny origami crane from the receipt.', ipa: '/ˌɔɹ.ɪˈɡɑː.mi/', origin: 'Japanese', chain: ['ja'], zipf: 3.6 },

  // Spelling Bee / Expert tier
  { word: 'perspicacious', pos: 'adj', def: 'Having a ready insight into and understanding of things.', ex: 'A perspicacious reviewer spotted the subtle edge case.', ipa: '/ˌpɝ.spɪˈkeɪ.ʃəs/', origin: 'Latin', chain: ['la'], zipf: 2.2 },
  { word: 'sesquipedalian', pos: 'adj', def: 'Characterized by long words; long-winded.', ex: 'Cut the sesquipedalian prose down to plain sentences.', ipa: '/ˌsɛs.kwɪ.pəˈdeɪl.jən/', origin: 'Latin', chain: ['la'], zipf: 2.0 },
  { word: 'logorrhea', pos: 'noun', def: 'A tendency to extreme talkativeness or wordiness.', ex: 'The keynote drifted into tedious logorrhea.', ipa: '/ˌlɔː.ɡəˈɹi.ə/', origin: 'Greek', chain: ['grc'], zipf: 1.9 },
  { word: 'autochthonous', pos: 'adj', def: 'Indigenous rather than descended from migrants.', ex: 'The island hosts several autochthonous pine species.', ipa: '/ɔːˈtɑːk.θə.nəs/', origin: 'Greek', chain: ['grc'], zipf: 1.9 },
  { word: 'pusillanimous', pos: 'adj', def: 'Showing a lack of courage or determination; timid.', ex: 'The compromise struck critics as overly pusillanimous.', ipa: '/ˌpju.səˈlæn.ə.məs/', origin: 'Latin', chain: ['la'], zipf: 2.1 },
  { word: 'onomatopoeia', pos: 'noun', def: 'Formation of a word from a sound associated with what is named.', ex: 'Words like buzz and sizzle are classic onomatopoeia.', ipa: '/ˌɑː.nəˌmæt.əˈpi.ə/', origin: 'Greek', chain: ['la', 'grc'], zipf: 3.0 },
  { word: 'milieu', pos: 'noun', def: 'A person’s social environment.', ex: 'The novel vividly evokes its coastal artistic milieu.', ipa: '/milˈju/', origin: 'French', chain: ['fr'], zipf: 3.4 },
  { word: 'surveillance', pos: 'noun', def: 'Close observation, especially of a suspected area or subject.', ex: 'Camera surveillance covered every loading bay.', ipa: '/sɚˈveɪ.ləns/', origin: 'French', chain: ['fr'], zipf: 4.5 },
  { word: 'questionnaire', pos: 'noun', def: 'A set of printed or written questions for a survey.', ex: 'Please finish the short questionnaire after testing.', ipa: '/ˌkwɛs.tʃəˈnɛɹ/', origin: 'French', chain: ['fr'], zipf: 4.1 },
  { word: 'acquaintance', pos: 'noun', def: 'A person one knows slightly, but not as a close friend.', ex: 'We ran into an old acquaintance at the market.', ipa: '/əˈkweɪn.təns/', origin: 'French', chain: ['fr', 'la'], zipf: 4.1 },
  { word: 'colonel', pos: 'noun', def: 'An army officer of high rank, above a lieutenant colonel.', ex: 'The retired colonel spoke at the memorial ceremony.', ipa: '/ˈkɝ.nəl/', origin: 'Italian', chain: ['fr', 'it'], zipf: 4.3 },
  { word: 'lieutenant', pos: 'noun', def: 'A deputy or substitute acting for a superior; a junior officer.', ex: 'The lieutenant briefed the night shift at midnight.', ipa: '/luˈtɛn.ənt/', origin: 'French', chain: ['fr'], zipf: 4.4 },
  { word: 'yacht', pos: 'noun', def: 'A medium-sized sailboat equipped for cruising or racing.', ex: 'A white yacht glided quietly past the breakwater.', ipa: '/jɑːt/', origin: 'Old English', chain: ['ang'], zipf: 4.1 },
  { word: 'gauge', pos: 'noun', def: 'An instrument that measures and gives a visual display of amount.', ex: 'Check the pressure gauge before disconnecting the hose.', ipa: '/ɡeɪdʒ/', origin: 'French', chain: ['fr'], zipf: 4.1 },
  { word: 'nausea', pos: 'noun', def: 'A feeling of sickness with an inclination to vomit.', ex: 'Ginger tea helped settle the sudden wave of nausea.', ipa: '/ˈnɔː.ʒə/', origin: 'Greek', chain: ['la', 'grc'], zipf: 4.0 },
  { word: 'vacuum', pos: 'noun', def: 'A space entirely devoid of matter.', ex: 'Sound cannot travel through the vacuum of space.', ipa: '/ˈvæk.jum/', origin: 'Latin', chain: ['la'], zipf: 4.3 },
  { word: 'weirdly', pos: 'adv', def: 'In a strange, uncanny, or bizarre manner.', ex: 'The empty hallway felt weirdly quiet at noon.', ipa: '/ˈwɪɹd.li/', origin: 'Old English', chain: ['ang'], zipf: 3.6, form: 'inflected' },
  { word: 'guarantee', pos: 'noun', def: 'A formal promise or assurance that conditions will be fulfilled.', ex: 'The rebuilt motor comes with a five-year guarantee.', ipa: '/ˌɡæɹ.ənˈti/', origin: 'French', chain: ['fr'], zipf: 4.6 },
  { word: 'handkerchief', pos: 'noun', def: 'A square of cotton or linen carried for wiping one’s face.', ex: 'He kept a folded linen handkerchief in his coat pocket.', ipa: '/ˈhæŋ.kɚ.tʃɪf/', origin: 'French', chain: ['fr'], zipf: 3.7 },
  { word: 'fluorescence', pos: 'noun', def: 'The emission of light by a substance that has absorbed light.', ex: 'Under UV light, the mineral showed bright green fluorescence.', ipa: '/flʊˈɹɛs.əns/', origin: 'Latin', chain: ['la'], zipf: 2.9 },
];

export function retagAllWords(): { tagged: number; spans: number } {
  const db = getDb();
  const words = db
    .prepare(`SELECT id, headword, ipa_us, surface_origin, wordfreq_zipf, rating_attempts FROM words`)
    .all() as Array<{
    id: number;
    headword: string;
    ipa_us: string | null;
    surface_origin: string;
    wordfreq_zipf: number;
    rating_attempts: number;
  }>;

  const delStmt = db.prepare(`DELETE FROM word_patterns WHERE word_id = ?`);
  const insStmt = db.prepare(
    `INSERT OR REPLACE INTO word_patterns(word_id, pattern_id, span_start, span_end) VALUES(?, ?, ?, ?)`,
  );
  const updWord = db.prepare(
    `UPDATE words SET irregularity_score = ?, tagger_version = ?, rating = CASE WHEN rating_attempts = 0 THEN ? ELSE rating END WHERE id = ?`,
  );

  let spanCount = 0;
  db.exec('BEGIN');
  try {
    for (const w of words) {
      const matches = tagWordPatterns(w.headword, w.ipa_us);
      delStmt.run(w.id);
      for (const m of matches) {
        insStmt.run(w.id, m.patternId, m.spanStart, m.spanEnd);
        spanCount++;
      }
      const irreg = estimateIrregularity(
        w.headword,
        w.ipa_us,
        matches.map((m) => m.patternId),
      );
      const prior = computeInitialWordRating({
        headword: w.headword,
        wordfreqZipf: w.wordfreq_zipf,
        irregularityScore: irreg,
        patternCount: matches.length,
        surfaceOrigin: (w.surface_origin || classifyOrigin(null).surfaceOrigin) as OriginFamily,
      });
      updWord.run(irreg, TAGGER_VERSION, prior.rating, w.id);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { tagged: words.length, spans: spanCount };
}

function seedStarter(): void {
  const db = getDb();
  const now = Date.now();
  const insertWord = db.prepare(
    `INSERT INTO words(
      headword, normalized, pos, definition, example_sentence, cloze_sentence,
      ipa_us, syllables, phonetic_key, surface_origin, root_chain_json,
      word_form_type, accepted_variants_json, wordfreq_zipf, irregularity_score,
      rating, rd, status, tagger_version, created_at
    ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
    ON CONFLICT(normalized) DO UPDATE SET
      definition = COALESCE(words.definition, excluded.definition),
      example_sentence = COALESCE(words.example_sentence, excluded.example_sentence),
      cloze_sentence = COALESCE(words.cloze_sentence, excluded.cloze_sentence),
      ipa_us = COALESCE(words.ipa_us, excluded.ipa_us),
      accepted_variants_json = CASE WHEN words.accepted_variants_json = '[]' THEN excluded.accepted_variants_json ELSE words.accepted_variants_json END`,
  );

  for (const e of STARTER_WORDS) {
    const norm = e.word.toLowerCase();
    const matches = tagWordPatterns(norm, e.ipa);
    const irreg = estimateIrregularity(norm, e.ipa, matches.map((m) => m.patternId));
    const prior = computeInitialWordRating({
      headword: norm,
      wordfreqZipf: e.zipf,
      irregularityScore: irreg,
      patternCount: matches.length,
      surfaceOrigin: e.origin,
    });
    const phonKey = e.ipa.replace(/[\/\[\]\.ː\s]/g, '');
    const syllables = Math.max(1, (e.ipa.match(/\./g) || []).length + 1);
    const cloze = makeClozeSentence(norm, e.ex);

    insertWord.run(
      norm,
      norm,
      e.pos,
      e.def,
      e.ex,
      cloze,
      e.ipa,
      syllables,
      phonKey,
      e.origin,
      JSON.stringify(e.chain),
      e.form || 'stem',
      JSON.stringify(e.variants || []),
      e.zipf,
      irreg,
      prior.rating,
      prior.rd,
      TAGGER_VERSION,
      now,
    );
  }

  const res = retagAllWords();
  console.log(`Seeded ${STARTER_WORDS.length} starter trap words; tagged ${res.tagged} total words (${res.spans} pattern spans).`);
}

if (process.argv.includes('--retag-only')) {
  const res = retagAllWords();
  console.log(`Retagged ${res.tagged} total words (${res.spans} pattern spans).`);
} else {
  seedStarter();
}
