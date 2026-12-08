(function () {
  // 由 Tauri 在 document 创建时注入，给渲染进程一个与 Electron preload 同名的 window.mail。
  // 所有方法签名必须与 src/preload/index.ts 保持一致（参数形状、事件名、取消订阅语义）。
  if (window.mail) return;

  // 关掉 WebView2 的默认右键菜单：应用自己的菜单在冒泡阶段照常工作
  // （preventDefault 不影响事件传播，只取消浏览器默认行为）。
  document.addEventListener(
    "contextmenu",
    function (event) {
      event.preventDefault();
    },
    true
  );

  var listeners = Object.create(null);

  function emit(name, payloadText) {
    var set = listeners[name];
    if (!set || set.length === 0) return;
    var payload;
    try {
      payload = JSON.parse(payloadText);
    } catch (err) {
      console.error("[bridge] 事件负载解析失败", name, err);
      return;
    }
    for (var i = 0; i < set.length; i += 1) {
      try {
        set[i](payload);
      } catch (err) {
        console.error("[bridge] 事件处理失败", name, err);
      }
    }
  }
  window.__maildeskEmit = emit;

  function request(cmd, args) {
    return window.__TAURI_INTERNALS__.invoke("ipc_request", {
      cmd: cmd,
      args: args === undefined ? null : args
    });
  }

  function listen(name, cb) {
    var set = listeners[name] || (listeners[name] = []);
    set.push(cb);
    return function () {
      var i = set.indexOf(cb);
      if (i >= 0) set.splice(i, 1);
    };
  }

  window.mail = {
    accounts: {
      list: function () {
        return request("accounts:list");
      },
      test: function (input) {
        return request("accounts:test", input);
      },
      create: function (input) {
        return request("accounts:create", input);
      },
      update: function (id, patch) {
        return request("accounts:update", { id: id, patch: patch });
      },
      remove: function (id) {
        return request("accounts:remove", id);
      }
    },
    folders: {
      list: function (accountId) {
        return request("folders:list", accountId);
      },
      scan: function (accountId) {
        return request("folders:scan", accountId);
      },
      setEnabled: function (accountId, paths) {
        return request("folders:set-enabled", [accountId, paths]);
      },
      reorder: function (ids) {
        return request("folders:reorder", ids);
      },
      markRead: function (folderId) {
        return request("folders:mark-read", folderId);
      },
      empty: function (folderId) {
        return request("folders:empty", folderId);
      },
      trashAll: function (folderId) {
        return request("folders:trash-all", folderId);
      },
      usage: function (accountId) {
        return request("folders:usage", accountId);
      },
      local: function () {
        return request("folders:local");
      },
      createLocal: function (name) {
        return request("folders:create-local", name);
      },
      renameLocal: function (id, name) {
        return request("folders:rename-local", [id, name]);
      },
      deleteLocal: function (id) {
        return request("folders:delete-local", id);
      }
    },
    archive: {
      rule: function (accountId) {
        return request("archive:rule", accountId);
      },
      saveRule: function (accountId, rule) {
        return request("archive:save", [accountId, rule]);
      },
      preview: function (accountId, rule) {
        return request("archive:preview", [accountId, rule]);
      },
      run: function (accountId) {
        return request("archive:run", accountId);
      }
    },
    messages: {
      list: function (folderId) {
        return request("messages:list", { folderId: folderId });
      },
      get: function (id) {
        return request("messages:get", id);
      },
      summary: function (id) {
        return request("messages:summary", id);
      },
      setRead: function (ids, read) {
        return request("messages:set-read", { ids: ids, read: read });
      },
      setFlagged: function (ids, flagged) {
        return request("messages:set-flagged", { ids: ids, flagged: flagged });
      },
      move: function (ids, targetFolderId) {
        return request("messages:move", { ids: ids, targetFolderId: targetFolderId });
      },
      copy: function (ids, targetFolderId) {
        return request("messages:copy", { ids: ids, targetFolderId: targetFolderId });
      },
      remove: function (ids, permanent) {
        return request("messages:delete", { ids: ids, permanent: permanent });
      },
      unreadCounts: function () {
        return request("messages:unread-counts");
      }
    },
    attachments: {
      save: function (messageId, attachmentId) {
        return request("attachments:save", { messageId: messageId, attachmentId: attachmentId });
      },
      saveAll: function (messageId) {
        return request("attachments:save-all", messageId);
      },
      preview: function (messageId, attachmentId) {
        return request("attachments:preview", { messageId: messageId, attachmentId: attachmentId });
      },
      open: function (messageId, attachmentId) {
        return request("attachments:open", { messageId: messageId, attachmentId: attachmentId });
      },
      onProgress: function (cb) {
        return listen("attachments:progress", cb);
      },
      downloads: function () {
        return request("attachments:downloads");
      },
      cancelDownload: function (attachmentId) {
        return request("attachments:cancel", attachmentId);
      },
      reveal: function (attachmentId) {
        return request("attachments:reveal", attachmentId);
      },
      clearDownloads: function () {
        return request("attachments:clear-downloads");
      },
      onDownloads: function (cb) {
        return listen("attachments:downloads", cb);
      },
      list: function (query) {
        return request("attachments:list", query);
      },
      download: function (messageId, attachmentId) {
        return request("attachments:download", { messageId: messageId, attachmentId: attachmentId });
      },
      locate: function (messageId, attachmentId, action) {
        return request("attachments:locate", {
          messageId: messageId,
          attachmentId: attachmentId,
          action: action
        });
      },
      remove: function (messageId, attachmentId) {
        return request("attachments:delete", { messageId: messageId, attachmentId: attachmentId });
      },
      onState: function (cb) {
        return listen("attachments:state", cb);
      }
    },
    search: {
      query: function (q, opts) {
        return request("search:query", { q: q, opts: opts });
      },
      count: function (q, opts) {
        return request("search:count", { q: q, opts: opts });
      }
    },
    sync: {
      now: function (accountId) {
        return request("sync:now", accountId);
      },
      status: function () {
        return request("sync:status");
      },
      overview: function () {
        return request("sync:overview");
      },
      reconnect: function (accountId) {
        return request("sync:reconnect", accountId);
      },
      onEvent: function (cb) {
        return listen("sync:event", cb);
      }
    },
    notify: {
      onOpen: function (cb) {
        return listen("notify:open", cb);
      }
    },
    settings: {
      get: function () {
        return request("settings:get");
      },
      set: function (patch) {
        return request("settings:set", patch);
      }
    },
    app: {
      getInfo: function () {
        return request("app:info");
      },
      openExternal: function (url) {
        return request("app:open-external", url);
      },
      setChrome: function (color) {
        return request("app:chrome", color);
      },
      minimizeWindow: function () {
        return request("window:minimize");
      },
      toggleMaximizeWindow: function () {
        return request("window:toggle-maximize");
      },
      closeWindow: function () {
        return request("window:close");
      },
      onMaximizeChange: function (cb) {
        var off = listen("window:state", cb);
        request("window:is-maximized")
          .then(function (maximized) {
            cb(maximized);
          })
          .catch(function () {
            /* 窗口还没就绪时忽略，后续 resize 事件会补上 */
          });
        return off;
      },
      logPath: function () {
        return request("app:log-path");
      },
      openLogFolder: function () {
        return request("app:open-log-folder");
      }
    }
  };
})();
