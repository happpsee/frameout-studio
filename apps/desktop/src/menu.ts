import { app, dialog, Menu, shell, type MenuItemConstructorOptions } from 'electron';
import { nativeText } from './language.ts';

export function installMenu(userData: string): void {
  const openData: MenuItemConstructorOptions = {
    label: nativeText('打开数据文件夹', 'Open data folder'),
    async click() {
      const error = await shell.openPath(userData);
      if (error)
        dialog.showErrorBox(
          nativeText('无法打开数据文件夹', 'Could not open the data folder'),
          error,
        );
    },
  };
  const appMenu: MenuItemConstructorOptions =
    process.platform === 'darwin'
      ? {
          label: app.name,
          submenu: [
            { role: 'about' },
            openData,
            { type: 'separator' },
            { role: 'services' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' },
          ],
        }
      : {
          label: nativeText('文件', 'File'),
          submenu: [openData, { type: 'separator' }, { role: 'quit' }],
        };
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      appMenu,
      { role: 'editMenu', label: nativeText('编辑', 'Edit') },
      { role: 'viewMenu', label: nativeText('显示', 'View') },
      { role: 'windowMenu', label: nativeText('窗口', 'Window') },
    ]),
  );
}
