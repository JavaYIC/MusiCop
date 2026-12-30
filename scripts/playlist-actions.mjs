// Use the same entry points as a user, including the overflow menu on a touch screen.
export async function exposePlaylistAction(page, selector) {
  const prefix = /^#playlist-(back|pin|locate|download-all|copy|queue)(?![\w-])/.test(selector) ? 'playlist'
    : /^#(collection-(locate|download-all|copy|queue)|favorite-(toolbar|filters|refresh|configure|merge-open|sync))(?![\w-])/.test(selector)
      ? 'collection' : undefined;
  if (!prefix || await page.locator('#' + prefix + '-options').isVisible()) return;
  await page.locator('#' + prefix + '-more-actions').click();
  await page.locator('#' + prefix + '-options').waitFor();
}

export async function clickControl(page, selector) {
  await exposePlaylistAction(page, selector);
  const control = page.locator(selector).first();
  if (/\.(row-options|add-queue)$/.test(selector)) {
    await control.locator('xpath=ancestor::*[contains(@class,"track-row")][1]').hover();
  }
  await control.click();
}
