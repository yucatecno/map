#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const axios = require('axios');
const cheerio = require('cheerio');
const puppeteer = require('puppeteer');

const DEFAULT_TIMEOUT = 10000; // ms
const DEFAULT_PUPPETEER_TIMEOUT = 20000; // ms
const DEFAULT_RETRIES = 2;
const DEFAULT_RETRY_DELAY = 1000; // ms
const DEFAULT_WAIT_UNTIL = 'load';
const DEFAULT_OUTPUT_DIR = 'reports';
const DEFAULT_HTTP_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) AccessibilityChecker/1.0 Safari/537.36';

const DEFAULT_URLS = [
  'https://www.google.com',
  'https://www.apple.com',
  'https://www.microsoft.com',
  'https://www.amazon.com',
  'https://www.wikipedia.org',
  'https://www.mozilla.org',
  'https://stackoverflow.com',
  'https://github.com',
  'https://www.npmjs.com',
  'https://nodejs.org',
  'https://www.python.org',
  'https://www.djangoproject.com',
  'https://expressjs.com',
  'https://vuejs.org',
  'https://react.dev',
  'https://angular.io',
  'https://svelte.dev',
  'https://nextjs.org',
  'https://nuxt.com',
  'https://www.mongodb.com',
  'https://www.postgresql.org',
  'https://www.mysql.com',
  'https://redis.io',
  'https://www.elastic.co',
  'https://www.heroku.com',
  'https://www.digitalocean.com',
  'https://www.netlify.com',
  'https://vercel.com',
  'https://www.cloudflare.com',
  'https://www.ibm.com',
  'https://www.oracle.com',
  'https://www.intel.com',
  'https://www.samsung.com',
  'https://www.lenovo.com',
  'https://www.hp.com',
  'https://www.dell.com',
  'https://www.sony.com',
  'https://www.nvidia.com',
  'https://www.tesla.com',
  'https://www.spacex.com'
];

function parseArgs(argv) {
  const args = argv.slice(2);
  const options = {
    file: null,
    inlineUrls: null,
    extraUrls: [],
    timeout: DEFAULT_TIMEOUT,
    puppeteerTimeout: DEFAULT_PUPPETEER_TIMEOUT,
    retries: DEFAULT_RETRIES,
    retryDelay: DEFAULT_RETRY_DELAY,
    waitUntil: DEFAULT_WAIT_UNTIL,
    outputDir: DEFAULT_OUTPUT_DIR,
    writeJson: true,
    writeCsv: true
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    switch (arg) {
      case '--file':
      case '-f':
        options.file = args[i + 1];
        i += 1;
        break;
      case '--urls':
        options.inlineUrls = args[i + 1];
        i += 1;
        break;
      case '--timeout':
        options.timeout = toNumber(args[i + 1], DEFAULT_TIMEOUT);
        i += 1;
        break;
      case '--puppeteer-timeout':
        options.puppeteerTimeout = toNumber(args[i + 1], DEFAULT_PUPPETEER_TIMEOUT);
        i += 1;
        break;
      case '--retries':
        options.retries = Math.max(0, toNumber(args[i + 1], DEFAULT_RETRIES));
        i += 1;
        break;
      case '--retry-delay':
        options.retryDelay = Math.max(0, toNumber(args[i + 1], DEFAULT_RETRY_DELAY));
        i += 1;
        break;
      case '--wait-until':
        options.waitUntil = args[i + 1] || DEFAULT_WAIT_UNTIL;
        i += 1;
        break;
      case '--output-dir':
        options.outputDir = args[i + 1] || DEFAULT_OUTPUT_DIR;
        i += 1;
        break;
      case '--no-json':
        options.writeJson = false;
        break;
      case '--no-csv':
        options.writeCsv = false;
        break;
      default:
        if (arg.startsWith('--')) {
          console.warn(`Unknown flag ignored: ${arg}`);
        } else {
          options.extraUrls.push(arg);
        }
        break;
    }
  }

  return options;
}

function toNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function loadUrls({ file, inlineUrls, extraUrls }) {
  let urls = [];

  if (file) {
    try {
      const loaded = loadUrlsFromFile(file);
      urls = urls.concat(loaded);
    } catch (error) {
      console.error(`Failed to load URLs from file: ${formatError(error)}`);
    }
  }

  if (inlineUrls) {
    const split = inlineUrls
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    urls = urls.concat(split);
  }

  if (extraUrls && extraUrls.length) {
    urls = urls.concat(extraUrls);
  }

  if (!urls.length) {
    urls = DEFAULT_URLS.slice();
  }

  const seen = new Set();
  return urls
    .map(normalizeUrl)
    .filter((url) => {
      if (!url) {
        return false;
      }
      const key = url.toLowerCase();
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
}

function loadUrlsFromFile(filePath) {
  const absolutePath = path.resolve(process.cwd(), filePath);
  const raw = fs.readFileSync(absolutePath, 'utf8');

  if (filePath.endsWith('.json')) {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      throw new Error('URL JSON file must contain an array of strings.');
    }
    return parsed.filter((item) => typeof item === 'string');
  }

  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function normalizeUrl(url) {
  if (!url) {
    return null;
  }
  const trimmed = String(url).trim();
  if (!trimmed) {
    return null;
  }
  if (!/^https?:\/\//i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

function shouldRetryStatus(statusCode) {
  return [408, 425, 429, 500, 502, 503, 504, 522, 524].includes(statusCode);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function httpCheck(url, config) {
  let attempt = 0;
  let lastErrorMessage;
  let lastStatusCode;
  let lastResponseTime;
  let lastBody;

  while (attempt <= config.retries) {
    attempt += 1;
    const start = Date.now();
    try {
      const response = await axios.get(url, {
        timeout: config.timeout,
        headers: {
          'User-Agent': config.httpUserAgent
        },
        maxRedirects: 5,
        validateStatus: () => true
      });

      const duration = Date.now() - start;
      const body = typeof response.data === 'string' ? response.data : '';
      const statusCode = response.status;
      const success = statusCode >= 200 && statusCode < 400;

      lastStatusCode = statusCode;
      lastResponseTime = duration;
      lastBody = body;

      if (!success) {
        lastErrorMessage = `Unexpected status code ${statusCode}`;
        if (attempt <= config.retries && shouldRetryStatus(statusCode)) {
          await sleep(config.retryDelay * attempt);
          continue;
        }
        return {
          success: false,
          statusCode,
          responseTime: duration,
          error: lastErrorMessage,
          body
        };
      }

      return {
        success: true,
        statusCode,
        responseTime: duration,
        error: undefined,
        body
      };
    } catch (error) {
      lastErrorMessage = formatError(error);
      lastResponseTime = Date.now() - start;
      if (attempt > config.retries) {
        break;
      }
      await sleep(config.retryDelay * attempt);
    }
  }

  return {
    success: false,
    statusCode: lastStatusCode,
    responseTime: lastResponseTime,
    error: lastErrorMessage || 'Request failed',
    body: lastBody
  };
}

async function cheerioCheck(url, config, htmlFromHttp) {
  const start = Date.now();
  try {
    let html = typeof htmlFromHttp === 'string' ? htmlFromHttp : '';

    if (!html || !html.trim()) {
      const response = await axios.get(url, {
        timeout: config.timeout,
        headers: {
          'User-Agent': config.httpUserAgent
        },
        responseType: 'text',
        validateStatus: () => true
      });

      if (response.status >= 200 && response.status < 400 && typeof response.data === 'string') {
        html = response.data;
      } else {
        const message = `Unable to fetch HTML for parsing (status ${response.status})`;
        return {
          success: false,
          parseTime: Date.now() - start,
          title: null,
          snippet: null,
          error: message
        };
      }
    }

    if (!html || !html.trim()) {
      return {
        success: false,
        parseTime: Date.now() - start,
        title: null,
        snippet: null,
        error: 'Empty HTML content'
      };
    }

    const $ = cheerio.load(html);
    const title = $('title').first().text().trim() || null;
    const mainText = $('main').text().replace(/\s+/g, ' ').trim() || $('body').text().replace(/\s+/g, ' ').trim();
    const headings = $('h1, h2, h3')
      .map((i, el) => $(el).text().replace(/\s+/g, ' ').trim())
      .get()
      .filter(Boolean);
    const snippetSource = mainText || headings[0] || title || null;
    const snippet = snippetSource ? snippetSource.slice(0, 200) : null;
    const hasContent = Boolean(mainText || headings.length || title);

    return {
      success: hasContent,
      parseTime: Date.now() - start,
      title,
      snippet,
      error: hasContent ? undefined : 'No meaningful HTML content detected'
    };
  } catch (error) {
    return {
      success: false,
      parseTime: Date.now() - start,
      title: null,
      snippet: null,
      error: formatError(error)
    };
  }
}

async function puppeteerCheck(url, browser, config) {
  if (!browser) {
    return {
      success: false,
      loadTime: null,
      title: null,
      error: 'Browser not available'
    };
  }

  let attempt = 0;
  let lastErrorMessage;
  let lastLoadTime = null;

  while (attempt <= config.retries) {
    attempt += 1;
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    await page.setUserAgent(config.browserUserAgent);
    page.setDefaultNavigationTimeout(config.puppeteerTimeout);

    const start = Date.now();

    try {
      await page.goto(url, {
        waitUntil: config.waitUntil,
        timeout: config.puppeteerTimeout
      });
      const loadTime = Date.now() - start;
      lastLoadTime = loadTime;
      const title = await page.title();
      await page.close();

      return {
        success: true,
        loadTime,
        title: title || null,
        error: undefined
      };
    } catch (error) {
      lastErrorMessage = formatError(error);
      lastLoadTime = Date.now() - start;
      try {
        await page.close();
      } catch (_) {
        // ignore close errors
      }

      if (attempt > config.retries) {
        break;
      }
      await sleep(config.retryDelay * attempt);
    }
  }

  return {
    success: false,
    loadTime: lastLoadTime,
    title: null,
    error: lastErrorMessage || 'Page failed to load'
  };
}

async function launchBrowser(config) {
  const baseOptions = {
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  };

  try {
    return await puppeteer.launch({ ...baseOptions, headless: 'new' });
  } catch (error) {
    if (String(error).includes('headless') || String(error).includes('Unknown value') || String(error).includes('is not supported')) {
      return puppeteer.launch({ ...baseOptions, headless: true });
    }
    throw error;
  }
}

function formatError(error) {
  if (!error) {
    return 'Unknown error';
  }
  if (typeof error === 'string') {
    return error;
  }
  if (axios.isAxiosError && axios.isAxiosError(error)) {
    if (error.response) {
      return `HTTP ${error.response.status}: ${error.response.statusText || 'Request failed'}`;
    }
    if (error.code === 'ECONNABORTED') {
      return `Request timed out after ${error.config?.timeout ?? 'unknown'} ms`;
    }
    return error.message || 'Request failed';
  }
  if (error instanceof Error) {
    if (error.name === 'TimeoutError') {
      return error.message || 'Operation timed out';
    }
    return error.message || error.toString();
  }
  return String(error);
}

function toCsv(results) {
  const header = [
    'URL',
    'HTTP_Success',
    'HTTP_Status_Code',
    'HTTP_Response_Time_ms',
    'HTTP_Error',
    'Cheerio_Success',
    'Cheerio_Title',
    'Cheerio_Parse_Time_ms',
    'Cheerio_Error',
    'Puppeteer_Success',
    'Puppeteer_Load_Time_ms',
    'Puppeteer_Title',
    'Puppeteer_Error'
  ];

  const rows = results.map((result) => [
    escapeCsv(result.url),
    escapeCsv(result.http.success),
    escapeCsv(result.http.statusCode ?? ''),
    escapeCsv(result.http.responseTime ?? ''),
    escapeCsv(result.http.error ?? ''),
    escapeCsv(result.cheerio.success),
    escapeCsv(result.cheerio.title ?? ''),
    escapeCsv(result.cheerio.parseTime ?? ''),
    escapeCsv(result.cheerio.error ?? ''),
    escapeCsv(result.puppeteer.success),
    escapeCsv(result.puppeteer.loadTime ?? ''),
    escapeCsv(result.puppeteer.title ?? ''),
    escapeCsv(result.puppeteer.error ?? '')
  ]);

  return [header.join(','), ...rows.map((row) => row.join(','))].join('\n');
}

function escapeCsv(value) {
  if (value === null || value === undefined) {
    return '';
  }
  const str = String(value).replace(/[\r\n]+/g, ' ').trim();
  if (str.includes(',') || str.includes('"')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

async function exportResults(results, config) {
  if (!config.writeJson && !config.writeCsv) {
    return { jsonPath: null, csvPath: null };
  }

  const outputDir = path.resolve(process.cwd(), config.outputDir);
  await fs.promises.mkdir(outputDir, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const baseName = `accessibility-results-${timestamp}`;

  let jsonPath = null;
  let csvPath = null;

  if (config.writeJson) {
    jsonPath = path.join(outputDir, `${baseName}.json`);
    await fs.promises.writeFile(jsonPath, JSON.stringify(results, null, 2), 'utf8');
  }

  if (config.writeCsv) {
    csvPath = path.join(outputDir, `${baseName}.csv`);
    await fs.promises.writeFile(csvPath, toCsv(results), 'utf8');
  }

  return { jsonPath, csvPath };
}

function printSummary(results, outputPaths) {
  console.log('\n=== Accessibility Check Summary ===');
  console.log(`Total sites tested: ${results.length}`);

  const summaryTable = results.map((result) => ({
    URL: result.url,
    HTTP: result.http.success ? `✅ ${result.http.statusCode}` : `❌ ${result.http.error || 'Error'}`,
    Cheerio: result.cheerio.success ? '✅' : `❌ ${result.cheerio.error || 'Error'}`,
    Puppeteer: result.puppeteer.success ? `✅ ${result.puppeteer.loadTime ?? ''} ms` : `❌ ${result.puppeteer.error || 'Error'}`
  }));

  console.table(summaryTable);

  const failures = results.filter(
    (result) => !result.http.success || !result.cheerio.success || !result.puppeteer.success
  );

  if (failures.length) {
    console.log('\nSites with issues:');
    failures.forEach((item) => {
      console.log(`- ${item.url}`);
      if (!item.http.success) {
        console.log(`  HTTP error: ${item.http.error || 'Unknown error'}`);
      }
      if (!item.cheerio.success) {
        console.log(`  Cheerio error: ${item.cheerio.error || 'Unknown error'}`);
      }
      if (!item.puppeteer.success) {
        console.log(`  Puppeteer error: ${item.puppeteer.error || 'Unknown error'}`);
      }
    });
  } else {
    console.log('\nAll sites passed the configured checks.');
  }

  if (outputPaths.jsonPath || outputPaths.csvPath) {
    console.log('\nReports saved to:');
    if (outputPaths.jsonPath) {
      console.log(`- JSON: ${outputPaths.jsonPath}`);
    }
    if (outputPaths.csvPath) {
      console.log(`- CSV: ${outputPaths.csvPath}`);
    }
  }
}

async function run() {
  const options = parseArgs(process.argv);
  const urls = loadUrls(options);

  if (!urls.length) {
    console.error('No URLs were provided for testing.');
    process.exit(1);
  }

  const config = {
    timeout: options.timeout,
    puppeteerTimeout: options.puppeteerTimeout,
    retries: options.retries,
    retryDelay: options.retryDelay,
    waitUntil: options.waitUntil,
    outputDir: options.outputDir,
    writeJson: options.writeJson,
    writeCsv: options.writeCsv,
    httpUserAgent: DEFAULT_HTTP_USER_AGENT,
    browserUserAgent: DEFAULT_HTTP_USER_AGENT
  };

  console.log('Starting accessibility checks...');
  console.log(`Total URLs: ${urls.length}`);
  console.log(`Timeout: ${config.timeout}ms (HTTP), ${config.puppeteerTimeout}ms (Puppeteer)`);
  console.log(`Retries: ${config.retries}, Retry delay: ${config.retryDelay}ms`);

  let browser;
  try {
    browser = await launchBrowser(config);
  } catch (error) {
    console.error(`Failed to launch Puppeteer: ${formatError(error)}`);
    process.exit(1);
  }

  const results = [];

  try {
    for (const url of urls) {
      console.log(`\nTesting ${url}`);
      const httpResult = await httpCheck(url, config);
      const cheerioResult = await cheerioCheck(url, config, httpResult.body);
      const puppeteerResult = await puppeteerCheck(url, browser, config);

      results.push({
        url,
        http: {
          success: httpResult.success,
          statusCode: httpResult.statusCode ?? null,
          responseTime: httpResult.responseTime ?? null,
          error: httpResult.error ?? null
        },
        cheerio: {
          success: cheerioResult.success,
          title: cheerioResult.title,
          parseTime: cheerioResult.parseTime ?? null,
          snippet: cheerioResult.snippet ?? null,
          error: cheerioResult.error ?? null
        },
        puppeteer: {
          success: puppeteerResult.success,
          loadTime: puppeteerResult.loadTime ?? null,
          title: puppeteerResult.title,
          error: puppeteerResult.error ?? null
        }
      });
    }
  } finally {
    if (browser) {
      await browser.close();
    }
  }

  const outputPaths = await exportResults(results, config);
  printSummary(results, outputPaths);
}

if (require.main === module) {
  run().catch((error) => {
    console.error(`Unexpected fatal error: ${formatError(error)}`);
    process.exit(1);
  });
}
