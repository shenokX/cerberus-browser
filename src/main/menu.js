'use strict';

const { Menu, dialog } = require('electron');

function buildApplicationMenu({
  getController,
  showManager,
  openPrivateWindow,
  requestQuit,
  getVersions,
  isDev,
}) {
  const controller = () => getController();

  const template = [
    {
      label: 'Файл',
      submenu: [
        {
          label: 'Новая вкладка',
          accelerator: 'CmdOrCtrl+T',
          click: () => controller()?.newTab(),
        },
        {
          label: 'Адресная строка',
          accelerator: 'CmdOrCtrl+L',
          click: () => controller()?.focusAddressBar(),
        },
        {
          label: 'Новое окно',
          accelerator: 'CmdOrCtrl+N',
          click: () => {
            const active = controller();
            if (active) {
              active.newWindow();
            } else {
              showManager();
            }
          },
        },
        {
          label: 'Новое приватное окно',
          accelerator: 'CmdOrCtrl+Shift+N',
          click: () => openPrivateWindow(),
        },
        {
          label: 'Менеджер профилей',
          accelerator: 'CmdOrCtrl+Shift+M',
          click: () => showManager(),
        },
        { type: 'separator' },
        {
          label: 'Закрыть вкладку',
          accelerator: 'CmdOrCtrl+W',
          click: () => {
            const active = controller();
            if (active?.activeTabId) {
              active.closeTab(active.activeTabId);
            }
          },
        },
        {
          label: 'Закрыть окно',
          accelerator: 'CmdOrCtrl+Shift+W',
          click: () => {
            const active = controller();
            if (active?.win && !active.win.isDestroyed()) {
              active.win.close();
            }
          },
        },
        { type: 'separator' },
        {
          label: 'Выйти из браузера',
          accelerator: 'CmdOrCtrl+Shift+Q',
          click: () => requestQuit(),
        },
      ],
    },
    {
      label: 'Правка',
      submenu: [
        { role: 'undo', label: 'Отменить' },
        { role: 'redo', label: 'Повторить' },
        { type: 'separator' },
        { role: 'cut', label: 'Вырезать' },
        { role: 'copy', label: 'Копировать' },
        { role: 'paste', label: 'Вставить' },
        { role: 'selectAll', label: 'Выделить всё' },
      ],
    },
    {
      label: 'Вид',
      submenu: [
        {
          label: 'Перезагрузить',
          accelerator: 'CmdOrCtrl+R',
          click: () => controller()?.reload(),
        },
        {
          label: 'Перезагрузить без кэша',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: () => controller()?.hardReload(),
        },
        { type: 'separator' },
        {
          label: 'Найти на странице',
          accelerator: 'CmdOrCtrl+F',
          click: () => controller()?.showFindBar(),
        },
        {
          label: 'Печать',
          accelerator: 'CmdOrCtrl+P',
          click: () => controller()?.printPage(),
        },
        { type: 'separator' },
        {
          label: 'Обычный масштаб',
          accelerator: 'CmdOrCtrl+0',
          click: () => controller()?.zoomPage('reset'),
        },
        {
          label: 'Увеличить',
          accelerator: 'CmdOrCtrl+=',
          click: () => controller()?.zoomPage('in'),
        },
        {
          label: 'Уменьшить',
          accelerator: 'CmdOrCtrl+-',
          click: () => controller()?.zoomPage('out'),
        },
        { type: 'separator' },
        {
          label: 'Панель закладок',
          accelerator: 'CmdOrCtrl+Shift+B',
          click: () => controller()?.toggleBookmarksBar(),
        },
        { type: 'separator' },
        {
          label: 'Полноэкранный режим',
          accelerator: 'F11',
          click: () => {
            const active = controller();
            if (active?.win && !active.win.isDestroyed()) {
              active.win.setFullScreen(!active.win.isFullScreen());
            }
          },
        },
        ...(isDev
          ? [
              {
                label: 'Инструменты разработчика',
                accelerator: 'CmdOrCtrl+Shift+I',
                click: () => {
                  const active = controller();
                  if (active?.win) {
                    active.win.webContents.toggleDevTools();
                  }
                },
              },
            ]
          : []),
      ],
    },
    {
      label: 'История',
      submenu: [
        {
          label: 'Назад',
          accelerator: 'Alt+Left',
          click: () => controller()?.goBack(),
        },
        {
          label: 'Вперёд',
          accelerator: 'Alt+Right',
          click: () => controller()?.goForward(),
        },
        { type: 'separator' },
        {
          label: 'Пароли',
          accelerator: 'CmdOrCtrl+Shift+P',
          click: () => controller()?.openPanel('passwords'),
        },
        {
          label: 'История',
          accelerator: 'CmdOrCtrl+H',
          click: () => controller()?.openPanel('history'),
        },
        {
          label: 'Закладки',
          accelerator: 'CmdOrCtrl+Shift+O',
          click: () => controller()?.openPanel('bookmarks'),
        },
        {
          label: 'Загрузки',
          accelerator: 'CmdOrCtrl+J',
          click: () => controller()?.openPanel('downloads'),
        },
        {
          label: 'Сжечь данные',
          accelerator: 'CmdOrCtrl+Shift+Delete',
          click: () => controller()?.openPanel('burn'),
        },
      ],
    },
    {
      label: 'Профиль',
      submenu: [
        {
          label: 'Менеджер профилей',
          click: () => showManager(),
        },
        {
          label: 'Расширения',
          accelerator: 'CmdOrCtrl+Shift+E',
          click: () => controller()?.openPanel('extensions'),
        },
        {
          label: 'Настройки',
          accelerator: 'CmdOrCtrl+,',
          click: () => controller()?.openPanel('settings'),
        },
        { type: 'separator' },
        {
          label: 'Заморозить профиль',
          click: () => controller()?.closeProfile(),
        },
      ],
    },
    {
      label: 'Вкладки',
      submenu: [
        {
          label: 'Следующая вкладка',
          accelerator: 'Ctrl+Tab',
          click: () => {
            const active = controller();
            if (!active) {
              return;
            }
            const ids = [...active.tabs.keys()];
            const index = ids.indexOf(active.activeTabId);
            active.activateTab(ids[(index + 1) % ids.length]);
          },
        },
        {
          label: 'Предыдущая вкладка',
          accelerator: 'Ctrl+Shift+Tab',
          click: () => {
            const active = controller();
            if (!active) {
              return;
            }
            const ids = [...active.tabs.keys()];
            const index = ids.indexOf(active.activeTabId);
            active.activateTab(ids[(index - 1 + ids.length) % ids.length]);
          },
        },
        {
          label: 'Восстановить закрытую вкладку',
          accelerator: 'CmdOrCtrl+Shift+T',
          click: () => controller()?.reopenClosedTab(),
        },
        { type: 'separator' },
        ...[1, 2, 3, 4, 5, 6, 7, 8].map((number) => ({
          label: `Вкладка ${number}`,
          accelerator: `CmdOrCtrl+${number}`,
          click: () => controller()?.selectTabByIndex(number - 1),
        })),
        {
          label: 'Последняя вкладка',
          accelerator: 'CmdOrCtrl+9',
          click: () => controller()?.selectTabByIndex(-1),
        },
      ],
    },
    {
      label: 'Справка',
      submenu: [
        {
          label: 'О Cerberus',
          click: () => {
            const versions = getVersions();
            dialog.showMessageBox({
              type: 'info',
              title: 'О Cerberus',
              message: `Cerberus ${versions.app}`,
              detail: `Версия Chromium ${versions.chromium}`,
              buttons: ['Закрыть'],
              noLink: true,
            });
          },
        },
      ],
    },
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
  return menu;
}

module.exports = {
  buildApplicationMenu,
};
