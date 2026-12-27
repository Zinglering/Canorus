// Everything a player owns and what it is worth, for ui/NetworthGui.js. The profile, the items and the prices all come through Skyblocker, which
// has its own access to the Hypixel API: no key is needed here, but the mod has to be installed.
//
// What comes out: sections (inventory, backpacks, ...) of pages (one backpack) of items, null for an empty slot.

import { safeJavaType } from '../core/Compat';
import { executeAsync, runOnMain } from '../core/Concurrency';

const SKYBLOCKER = 'de.hysky.skyblocker.';
const LOADERS = SKYBLOCKER + 'skyblock.profileviewer.inventory.itemLoaders.';

let types = null;
function java() {
    if (!types) {
        types = {
            http: safeJavaType(SKYBLOCKER + 'utils.Http'),
            api: safeJavaType(SKYBLOCKER + 'utils.ApiUtils'),
            items: safeJavaType(SKYBLOCKER + 'utils.ItemUtils'),
            networth: safeJavaType(SKYBLOCKER + 'utils.networth.NetworthCalculator'),
            repo: safeJavaType(SKYBLOCKER + 'skyblock.itemlist.ItemRepository'),
            Loader: safeJavaType(LOADERS + 'ItemLoader'),
            PetLoader: safeJavaType(LOADERS + 'PetsInventoryItemLoader'),
            misc: safeJavaType('net.azureaaron.networth.MiscCalculators'),
            json: safeJavaType('com.google.gson.JsonParser'),
        };
    }
    return types;
}

const plain = (text) => String(text || '').replace(/\u00A7./g, '');
export const words = (id) => {
    const text = String(id).replace(/[_:]+/g, ' ').trim().toLowerCase();
    return text.charAt(0).toUpperCase() + text.slice(1);
};
const byNumber = (a, b) => Number(a) - Number(b);

// ---- Reading the profile ----------------------------------------------------------------------------------------------------

const has = (o, key) => !!o && o.has(key) && !o.get(key).isJsonNull();
const child = (o, key) => (has(o, key) && o.get(key).isJsonObject() ? o.getAsJsonObject(key) : null);
const number = (o, key) => (has(o, key) ? Number(o.get(key).getAsDouble()) : 0);
const keysOf = (o) => {
    const keys = [];
    const list = o ? o.keySet().toArray() : [];
    for (let i = 0; i < list.length; i++) keys.push(String(list[i]));
    return keys;
};

const priceOf = (id) => Number(java().items.getItemPrice(id).orElse(0));

// What the value of one item is made of, the dearest part first; the same part several times is one line.
function partsOf(result) {
    const sums = {};
    const list = result.calculations();
    for (let i = 0; i < list.size(); i++) {
        const c = list.get(i);
        const name = words(c.id());
        sums[name] = (sums[name] || 0) + Number(c.price());
    }
    const parts = Object.keys(sums).map((name) => ({ name, price: sums[name] }));
    if (parts.length) parts.push({ name: 'The item itself', price: Number(result.base()) });
    return parts.filter((p) => p.price > 0).sort((a, b) => b.price - a.price);
}

function toItem(stack) {
    if (!stack || stack.isEmpty()) return null;
    const J = java();
    const name = plain(stack.getHoverName().getString());
    const lore = J.items.getLore(stack);
    let text = '';
    for (let i = 0; i < lore.size(); i++) text += ' ' + plain(lore.get(i).getString());
    const item = { stack, name, id: String(stack.getSkyblockId() || ''), uuid: String(stack.getUuid() || ''), rarity: String(stack.getSkyblockRarity()), count: Number(stack.getCount()), text, price: 0, parts: [], counted: true };
    try {
        const result = J.networth.getItemNetworth(stack);
        item.price = Number(result.price()) || 0;
        item.parts = partsOf(result);
    } catch (error) {} // one item nobody can price does not spoil the rest
    return item;
}

function readItems(json, loader) {
    const out = [];
    if (!json) return out;
    const list = loader.loadItems(json);
    for (let i = 0; i < list.size(); i++) out.push(toItem(list.get(i)));
    return out;
}

// Sacks and essence are only numbers in the profile, so their icon is looked up.
function countedItem(id, count, price, repoId) {
    const found = java().repo.getItemStack(repoId);
    const stack = found ? found.getStackOrThrow() : null;
    return { stack, name: stack ? plain(stack.getHoverName().getString()) : words(id), id, uuid: '', rarity: stack ? String(stack.getSkyblockRarity()) : '', count, many: true, text: '', price, parts: [], counted: true };
}

const chunks = (items, size) => {
    const out = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
};
const page = (title, items, cols) => ({ title, items, cols: cols || 9 });

// Sets of armor or equipment the way the wardrobe shows them: one set is one column. What is worn right now is in here a second time and must not
// be counted again.
function readSets(json, pieces, worn, loader, title) {
    const equipped = json && has(json, 'equipped_set') ? String(json.get('equipped_set').getAsString()) : '';
    const sets = keysOf(json).filter((k) => child(json, k)).sort(byNumber).map((k) => {
        const set = child(json, k);
        return pieces.map((piece) => {
            const item = readItems(child(set, piece), loader)[0] || null;
            if (item && worn.some((w) => w && (item.uuid ? w.uuid === item.uuid : k === equipped && w.name === item.name))) item.counted = false;
            return item;
        });
    });
    return chunks(sets, 9)
        .map((group, i) => {
            const items = [];
            for (let row = 0; row < pieces.length; row++) for (let col = 0; col < 9; col++) items.push(group[col] ? group[col][row] : null);
            return page(title + ' ' + (i * 9 + 1) + ' to ' + (i * 9 + group.length), items);
        })
        .filter((p) => p.items.some((it) => it));
}

function readMember(member) {
    const J = java();
    const loader = new J.Loader();
    const inv = child(member, 'inventory');
    const bags = child(inv, 'bag_contents');
    const sections = [];
    const add = (id, title, pages) => {
        const full = pages.filter((p) => p.items.some((it) => it));
        if (full.length) sections.push({ id, title, pages: full });
    };

    const armor = readItems(child(inv, 'inv_armor'), loader).reverse();
    const equipment = readItems(child(inv, 'equipment_contents'), loader);
    const main = readItems(child(inv, 'inv_contents'), loader);
    add('inventory', 'Inventory', [page('Inventory', main.slice(9).concat(main.slice(0, 9))), page('Armor', armor, 4), page('Equipment', equipment, 4)]);
    add('ender', 'Ender Chest', chunks(readItems(child(inv, 'ender_chest_contents'), loader), 45).map((items, i) => page('Ender Chest ' + (i + 1), items)));
    const packs = child(inv, 'backpack_contents');
    add('backpacks', 'Backpacks', keysOf(packs).sort(byNumber).map((k) => page('Backpack ' + (Number(k) + 1), readItems(child(packs, k), loader))));
    add('vault', 'Personal Vault', [page('Personal Vault', readItems(child(inv, 'personal_vault_contents'), loader))]);
    add('accessories', 'Accessories', chunks(readItems(child(bags, 'talisman_bag'), loader), 45).map((items, i) => page('Accessory Bag ' + (i + 1), items)));
    const loadout = child(member, 'loadout');
    add('wardrobe', 'Wardrobe', [page('Wardrobe', readItems(child(inv, 'wardrobe_contents'), loader))]
        .concat(readSets(child(loadout, 'armor'), ['HELMET', 'CHESTPLATE', 'LEGGINGS', 'BOOTS'], armor, loader, 'Armor sets'))
        .concat(readSets(child(loadout, 'equipment'), [1, 2, 3, 4].map((n) => 'EQUIPMENT_SLOT_' + n), equipment, loader, 'Equipment sets')));
    if (child(member, 'pets_data')) add('pets', 'Pets', [page('Pets', readItems(member, new J.PetLoader()))]);

    const sacks = child(inv, 'sacks_counts');
    const inSacks = keysOf(sacks)
        .filter((id) => number(sacks, id) > 0)
        .map((id) => countedItem(id, number(sacks, id), Number(J.misc.calculateSackItem(id, number(sacks, id), priceOf).price()) || 0, id.replace(':', '-')))
        .sort((a, b) => b.price - a.price);
    add('sacks', 'Sacks', [page('Sacks', inSacks)]);
    const essence = child(child(member, 'currencies'), 'essence');
    const kinds = keysOf(essence).filter((k) => number(child(essence, k), 'current') > 0);
    add('essence', 'Essence', [page('Essence', kinds.map((k) => countedItem('ESSENCE_' + k, number(child(essence, k), 'current'), priceOf('ESSENCE_' + k) * number(child(essence, k), 'current'), 'ESSENCE_' + k)))]);

    const icons = child(inv, 'backpack_icons');
    add('bags', 'Other Bags', [
        page('Quiver', readItems(child(bags, 'quiver'), loader)),
        page('Potion Bag', readItems(child(bags, 'potion_bag'), loader)),
        page('Fishing Bag', readItems(child(bags, 'fishing_bag'), loader)),
        page('Sack of Sacks', readItems(child(bags, 'sacks_bag'), loader)),
        page('The backpacks themselves', keysOf(icons).sort(byNumber).map((k) => readItems(child(icons, k), loader)[0] || null)),
    ]);
    return sections;
}

// Adds up what was read. Purse and bank are lines of the breakdown without items.
export function total(data) {
    const every = [];
    data.sections.forEach((s) => {
        s.value = 0;
        s.pages.forEach((p) => {
            p.value = 0;
            p.items.forEach((item) => {
                if (!item || !item.counted) return;
                p.value += item.price;
                every.push({ item, section: s, page: p });
            });
            s.value += p.value;
        });
    });
    data.breakdown = data.sections
        .map((s) => ({ id: s.id, title: s.title, value: s.value }))
        .concat([{ id: null, title: 'Purse', value: data.purse }, { id: null, title: 'Bank', value: data.bank }])
        .filter((b) => b.value > 0)
        .sort((a, b) => b.value - a.value);
    data.total = data.breakdown.reduce((sum, b) => sum + b.value, 0);
    data.best = every.sort((a, b) => b.item.price - a.item.price).filter((e) => e.item.price > 0).slice(0, 12);
    return data;
}

// Every page with an item that fits, and which slots they are. All words have to fit the name; only when no name does, the lore counts too.
export function search(data, query) {
    const wanted = String(query).toLowerCase().split(/\s+/).filter((w) => w);
    const find = (textOf) => {
        const pages = [];
        let count = 0;
        let value = 0;
        if (!wanted.length) return { pages, count, value };
        data.sections.forEach((section) =>
            section.pages.forEach((p) => {
                const hits = p.items.map((item) => {
                    if (!item || !item.counted) return false;
                    const text = textOf(item).toLowerCase();
                    return wanted.every((w) => text.includes(w));
                });
                if (!hits.some((h) => h)) return;
                hits.forEach((h, i) => {
                    if (!h) return;
                    count += p.items[i].count;
                    value += p.items[i].price;
                });
                pages.push({ section, page: p, hits });
            })
        );
        return { pages, count, value };
    };
    const named = find((item) => item.name + ' ' + words(item.id));
    return named.count ? named : Object.assign(find((item) => item.name + item.text), { inLore: true });
}

function ask(path, query, what) {
    const J = java();
    const answer = J.http.sendHypixelRequest(path, query);
    if (answer.ok()) return J.json.parseString(answer.content()).getAsJsonObject();
    if (answer.ratelimited()) throw 'Too many requests. Wait a minute and try again.';
    throw what + ' (error ' + answer.statusCode() + ').';
}

function load(name) {
    const J = java();
    if (!J.http || !J.Loader || !J.networth || !J.misc) throw 'This needs the Skyblocker mod.';
    const uuid = String(J.api.name2Uuid(name) || '').replace(/-/g, '');
    if (!uuid) throw 'There is no player called ' + name + '.';
    const answer = ask('skyblock/profiles', '?uuid=' + uuid, 'The profile could not be loaded');
    const profiles = has(answer, 'profiles') ? answer.getAsJsonArray('profiles') : null;
    let profile = null;
    for (let i = 0; profiles && i < profiles.size(); i++) {
        const p = profiles.get(i).getAsJsonObject();
        if (has(p, 'selected') && p.get('selected').getAsBoolean()) profile = p;
    }
    const member = child(child(profile, 'members'), uuid);
    if (!member) throw name + ' has no SkyBlock profile.';
    return total({
        player: name,
        profile: has(profile, 'cute_name') ? String(profile.get('cute_name').getAsString()) : '',
        level: Math.floor(number(child(member, 'leveling'), 'experience') / 100),
        purse: number(child(member, 'currencies'), 'coin_purse'),
        bank: number(child(profile, 'banking'), 'balance') + number(child(member, 'profile'), 'bank_account'),
        hidden: !child(child(member, 'inventory'), 'inv_contents'),
        sections: readMember(member),
        at: Date.now(),
    });
}

// Runs in the background; done(error, data) is called back in the game's own thread.
export function loadNetworth(name, done) {
    executeAsync(
        () => {
            const data = load(name);
            runOnMain(() => done(null, data));
        },
        (error) => done(typeof error === 'string' ? error : 'Something went wrong: ' + String((error && error.message) || error), null)
    );
}
