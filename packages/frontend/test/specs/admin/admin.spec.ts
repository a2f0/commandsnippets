import {BasePage} from '../../pageobjects/base';

describe('Admin page', () => {
  it("shows a user's logins from their menu, then everyone's", async () => {
    await BasePage.signIn('admin');
    // Where the account was made from.
    await expect(BasePage.adminUserRow('7')).toHaveText(
      expect.stringContaining('203.0.113.7 · NZ')
    );

    await BasePage.adminUserMenuButton('7').waitAndLeftClick();
    await BasePage.adminUserMenuViewLogins.waitAndLeftClick();
    await expect(BasePage.adminLogins).toHaveText(
      expect.stringContaining('Logins of alice')
    );
    await expect(BasePage.adminLogins).toHaveText(
      expect.stringContaining('2001:db8::7')
    );
    await browser.toBeRequestedTimes(
      'GET',
      'http://localhost:9001/api/v1/admin/logins?page%5Bnumber%5D=1&page%5Bsize%5D=25&filter%5Buser_id%5D=7',
      1
    );

    await BasePage.adminLoginsShowAll.waitAndLeftClick();
    await browser.toBeRequestedTimes(
      'GET',
      'http://localhost:9001/api/v1/admin/logins?page%5Bnumber%5D=1&page%5Bsize%5D=25',
      1
    );
    await expect(BasePage.adminLogins).not.toHaveText(
      expect.stringContaining('Logins of alice')
    );
    await expect(BasePage.adminLogins).toHaveText(
      expect.stringContaining('New account')
    );

    expect(browser.currentTestErrors).toHaveLength(0);
  });

  it('lets staff deactivate and mark a user from its menu, and see it in the audit log', async () => {
    await BasePage.signIn('admin');

    // /admin is the admin page, not the page of a user named "admin".
    await expect(BasePage.adminPage).toBeDisplayed();
    await expect(BasePage.adminUserRow('7')).toHaveText(
      expect.stringContaining('alice@example.com')
    );
    // Staff get the mode tabs once the page has confirmed their access.
    await expect(BasePage.adminModeTab).toHaveAttribute(
      'aria-selected',
      'true'
    );
    // Their own account's menu opens, but cannot deactivate or mark it.
    await BasePage.adminUserMenuButton('1').waitAndLeftClick();
    await expect(BasePage.adminUserMenuDeactivate).toHaveAttribute(
      'aria-disabled',
      'true'
    );
    await expect(BasePage.adminUserMenuMarkForDeletion).toHaveAttribute(
      'aria-disabled',
      'true'
    );
    await browser.keys('Escape');
    await BasePage.adminUserMenuDeactivate.waitForExist({reverse: true});

    // The row's ⋮ button opens its menu.
    await BasePage.adminUserMenuButton('7').waitAndLeftClick();
    await BasePage.adminUserMenuDeactivate.waitAndLeftClick();
    await BasePage.adminConfirmButton.waitAndLeftClick();
    await expect(BasePage.adminUserRow('7')).toHaveText(
      expect.stringContaining('Deactivated')
    );
    await browser.toBeRequestedTimes(
      'PATCH',
      'http://localhost:9001/api/v1/admin/users/7',
      1
    );

    // So does a right-click on the row, once the confirmation has closed: a
    // right-click while it fades out lands on its backdrop, not the row.
    await $('[role="dialog"]').waitForExist({reverse: true});
    await BasePage.adminUserRow('7').click({button: 'right'});
    await expect(BasePage.adminUserMenuReactivate).toBeDisplayed();
    await BasePage.adminUserMenuMarkForDeletion.waitAndLeftClick();
    await BasePage.adminConfirmButton.waitAndLeftClick();
    await expect(BasePage.adminUserRow('7')).toHaveText(
      expect.stringContaining('Marked for deletion')
    );
    await browser.toBeRequestedTimes(
      'PATCH',
      'http://localhost:9001/api/v1/admin/users/7',
      2
    );

    await BasePage.adminAuditLogTab.waitAndLeftClick();
    await expect(BasePage.adminAuditLog).toHaveText(
      expect.stringContaining('Marked for deletion')
    );
    await expect(BasePage.adminAuditLog).toHaveText(
      expect.stringContaining('alice')
    );

    // The User tab switches back to the app as any user sees it.
    await BasePage.userModeTab.waitAndLeftClick();
    await expect(BasePage.adminPage).not.toBeDisplayed();
    await expect(BasePage.userModeTab).toHaveAttribute('aria-selected', 'true');
    await BasePage.adminModeTab.waitAndLeftClick();
    await expect(BasePage.adminPage).toBeDisplayed();

    expect(browser.currentTestErrors).toHaveLength(0);
  });
});
