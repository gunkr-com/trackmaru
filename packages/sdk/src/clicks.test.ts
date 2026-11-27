// Click kind rule (plan-v2 §4.2 RV1-M06, events.schema ClickProps) and form props (FormProps).
// The nearest a[href] decides outbound / download / contact; data-tm-click on the element or an ancestor adds a
// label without changing the kind; tagged = data-tm-click without one of the three kinds. section = nearest
// data-tm-section. Only slug values are sent; never text, id, class, coordinates, input values or names.
import { afterEach, describe, expect, it } from 'vitest';
import { CONSTANTS } from '@trackmaru/contracts/constants';
import { classifyClick, formProps } from './clicks.ts';

const OWN = window.location.hostname; // jsdom resolves relative hrefs against its own document URL
function dom(html: string): HTMLElement {
  document.body.innerHTML = html;
  return document.body;
}
const $ = (sel: string) => document.querySelector(sel)!;
afterEach(() => {
  document.body.innerHTML = '';
});

describe('outbound', () => {
  it('external http(s) link → host only (lower case); label and section from ancestors', () => {
    dom(`<section data-tm-section="contact"><div data-tm-click="insta"><a id="x" class="c" href="https://Social.Example/u/jane?ref=1#a"><span>SENTINEL</span></a></div></section>`);
    expect(classifyClick($('span'), OWN)).toEqual({ kind: 'outbound', host: 'social.example', label: 'insta', section: 'contact' });
  });

  it('an external link to a file is still outbound (external host wins)', () => {
    dom(`<a href="https://cdn.example/files/a.pdf">f</a>`);
    expect(classifyClick($('a'), OWN)).toEqual({ kind: 'outbound', host: 'cdn.example' });
  });

  it('a subdomain is another host; the same host name on another port is internal', () => {
    dom(`<a id="s" href="https://www.${OWN}/x">s</a><a id="p" href="http://${OWN}:9999/x">p</a>`);
    expect(classifyClick($('#s'), OWN)).toEqual({ kind: 'outbound', host: `www.${OWN}` });
    expect(classifyClick($('#p'), OWN)).toBeNull();
  });
});

describe('download', () => {
  it('same-host link whose last segment has a download extension → sanitized dpath + ext (no query, fragment)', () => {
    dom(`<div data-tm-section="list"><a href="/files/resume.PDF?token=abc#p2">cv</a></div>`);
    expect(classifyClick($('a'), OWN)).toEqual({ kind: 'download', dpath: '/files/resume.PDF', ext: 'pdf', section: 'list' });
  });

  it('dpath uses the path rules (an e-mail segment is masked)', () => {
    dom(`<a href="/u/jane.doe@example.com/report.csv">r</a>`);
    expect(classifyClick($('a'), OWN)).toEqual({ kind: 'download', dpath: '/u/[email]/report.csv', ext: 'csv' });
  });

  it.each(CONSTANTS.event.download_extensions)('extension %s is a download', (ext) => {
    dom(`<a href="/f/file.${ext}">f</a>`);
    expect(classifyClick($('a'), OWN)).toMatchObject({ kind: 'download', ext });
  });

  it('other extensions and extension-less paths are not downloads', () => {
    dom(`<a id="h" href="/page.html">h</a><a id="n" href="/files/report">n</a><a id="d" href="/files.pdf/">d</a>`);
    expect(classifyClick($('#h'), OWN)).toBeNull();
    expect(classifyClick($('#n'), OWN)).toBeNull();
    expect(classifyClick($('#d'), OWN)).toBeNull();
  });
});

describe('contact', () => {
  it('mailto: / tel: → scheme only (never the address or number)', () => {
    dom(`<a id="m" href="mailto:jane.doe@example.com?subject=hi">m</a><a id="t" href="tel:+1-555-0100" data-tm-click="call">t</a>`);
    expect(classifyClick($('#m'), OWN)).toEqual({ kind: 'contact', scheme: 'mailto' });
    expect(classifyClick($('#t'), OWN)).toEqual({ kind: 'contact', scheme: 'tel', label: 'call' });
  });
});

describe('tagged and nothing', () => {
  it('a non-link element with data-tm-click → tagged with its label', () => {
    dom(`<div data-tm-section="hero"><button data-tm-click="open_modal"><i>SENTINEL</i></button></div>`);
    expect(classifyClick($('i'), OWN)).toEqual({ kind: 'tagged', label: 'open_modal', section: 'hero' });
  });

  it('no link kind and no label → nothing; javascript:/data: links are not a kind', () => {
    dom(`<button id="b">b</button><a id="i" href="/next">i</a><a id="j" href="javascript:void(0)">j</a><a id="d" href="data:text/plain,x">d</a><a id="e">no href</a>`);
    for (const id of ['#b', '#i', '#j', '#d', '#e']) expect(classifyClick($(id), OWN)).toBeNull();
  });

  it('labels and sections outside the slug pattern are dropped; a tagged click without a valid label is nothing', () => {
    dom(`<div data-tm-section="Bad Section"><a id="o" href="https://ext.example/" data-tm-click="Not Slug">o</a><button id="b" data-tm-click="Not Slug">b</button></div>`);
    expect(classifyClick($('#o'), OWN)).toEqual({ kind: 'outbound', host: 'ext.example' });
    expect(classifyClick($('#b'), OWN)).toBeNull();
  });

  it('a click on a text node’s parent or a non-element target is handled', () => {
    dom(`<a href="https://ext.example/">text</a>`);
    expect(classifyClick($('a').firstChild as unknown as Element, OWN)).toEqual({ kind: 'outbound', host: 'ext.example' });
    expect(classifyClick(null, OWN)).toBeNull();
  });
});

describe('formProps', () => {
  it('submit: label from data-tm-form on the form or an ancestor, section; no field names or values', () => {
    dom(`<div data-tm-section="contact"><form data-tm-form="inquiry"><input name="email" value="jane.doe@example.com"></form></div>`);
    expect(formProps($('form'), 'submit')).toEqual({ stage: 'submit', form: 'inquiry', section: 'contact' });
  });

  it('an unlabeled form still reports the submit attempt', () => {
    dom(`<form><input name="q"></form>`);
    expect(formProps($('form'), 'submit')).toEqual({ stage: 'submit' });
  });

  it('success: label given by the data-tm-success value', () => {
    dom(`<section data-tm-section="contact"><p data-tm-success="inquiry">Thanks</p></section>`);
    expect(formProps($('p'), 'success', 'inquiry')).toEqual({ stage: 'success', form: 'inquiry', section: 'contact' });
  });
});

describe('architect decision B (ADR-009): a link of none of the three kinds with data-tm-click is tagged', () => {
  it('internal link or javascript: link with a label → tagged {label, section?}; the destination is not sent', () => {
    dom(`<div data-tm-section="hero"><a id="i" href="/pricing?plan=pro" data-tm-click="cta_pricing">p</a><a id="j" href="javascript:void(0)" data-tm-click="open_menu">m</a></div>`);
    expect(classifyClick($('#i'), OWN)).toEqual({ kind: 'tagged', label: 'cta_pricing', section: 'hero' });
    expect(classifyClick($('#j'), OWN)).toEqual({ kind: 'tagged', label: 'open_menu', section: 'hero' });
  });
});
