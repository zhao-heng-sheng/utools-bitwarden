// 演示数据：全部虚构，仅为离线预览界面用
window.__DEMO__ = {
  "folders": [
    {
      "id": "f1b2c3d4-0000-4000-8000-000000000001",
      "name": "工作",
      "object": "folder"
    },
    {
      "id": "f1b2c3d4-0000-4000-8000-000000000002",
      "name": "个人",
      "object": "folder"
    },
    {
      "id": "f1b2c3d4-0000-4000-8000-000000000003",
      "name": "服务器",
      "object": "folder"
    },
    {
      "id": "f1b2c3d4-0000-4000-8000-000000000004",
      "name": "邮箱",
      "object": "folder"
    },
    {
      "id": "f1b2c3d4-0000-4000-8000-000000000005",
      "name": "API 密钥",
      "object": "folder"
    }
  ],
  "items": [
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000001",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000001",
      "type": 1,
      "name": "公司 GitLab",
      "notes": "内网 GitLab，登录后记得开两步验证。",
      "favorite": true,
      "login": {
        "username": "demo.user",
        "password": "demo-pass-1",
        "totp": null,
        "uris": [
          {
            "uri": "https://gitlab.example.com"
          }
        ]
      },
      "fields": [],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z"
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000002",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000001",
      "type": 1,
      "name": "OA 系统",
      "notes": "",
      "favorite": false,
      "login": {
        "username": "demo.user",
        "password": "demo-pass-2",
        "totp": null,
        "uris": [
          {
            "uri": "https://oa.example.com"
          }
        ]
      },
      "fields": [],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z"
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000003",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000001",
      "type": 1,
      "name": "财务系统",
      "notes": "",
      "favorite": false,
      "login": {
        "username": "finance.demo",
        "password": "demo-pass-3",
        "totp": null,
        "uris": [
          {
            "uri": "https://fin.example.com"
          }
        ]
      },
      "fields": [
        {
          "name": "成本中心",
          "value": "CC-1024",
          "type": 0
        },
        {
          "name": "授权人",
          "value": "示例主管",
          "type": 0
        }
      ],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z"
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000004",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000001",
      "type": 1,
      "name": "Jenkins",
      "notes": "",
      "favorite": false,
      "login": {
        "username": "deploy",
        "password": "demo-pass-4",
        "totp": null,
        "uris": [
          {
            "uri": "https://ci.example.com"
          }
        ]
      },
      "fields": [],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z"
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000005",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000004",
      "type": 1,
      "name": "邮箱 Web",
      "notes": "",
      "favorite": false,
      "login": {
        "username": "me@example.com",
        "password": "demo-pass-5",
        "totp": null,
        "uris": [
          {
            "uri": "https://mail.example.com"
          }
        ]
      },
      "fields": [],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z"
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000006",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000004",
      "type": 1,
      "name": "邮箱 IMAP",
      "notes": "客户端用：服务器 imap.example.com，端口 993，SSL。",
      "favorite": false,
      "login": {
        "username": "me@example.com",
        "password": "demo-imap-pass",
        "totp": null,
        "uris": [
          {
            "uri": "imap.example.com"
          }
        ]
      },
      "fields": [],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z"
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000007",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000002",
      "type": 1,
      "name": "个人网盘",
      "notes": "",
      "favorite": false,
      "login": {
        "username": "me@example.com",
        "password": "demo-pass-6",
        "totp": null,
        "uris": [
          {
            "uri": "https://pan.example.com"
          }
        ]
      },
      "fields": [],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z"
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000008",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000002",
      "type": 1,
      "name": "路由器后台",
      "notes": "",
      "favorite": false,
      "login": {
        "username": "admin",
        "password": "demo-admin-pass",
        "totp": null,
        "uris": [
          {
            "uri": "http://192.168.1.1"
          }
        ]
      },
      "fields": [],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z"
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000009",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000003",
      "type": 1,
      "name": "NAS 管理",
      "notes": "",
      "favorite": false,
      "login": {
        "username": "admin",
        "password": "demo-nas-pass",
        "totp": null,
        "uris": [
          {
            "uri": "https://nas.example.lan:5001"
          }
        ]
      },
      "fields": [],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z"
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000010",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000003",
      "type": 1,
      "name": "数据库（只读）",
      "notes": "主机 db.example.lan:5432\n库名 appdb\n只读账号，导出前先看磁盘余量。",
      "favorite": false,
      "login": {
        "username": "readonly",
        "password": "demo-db-pass",
        "totp": null,
        "uris": []
      },
      "fields": [
        {
          "name": "连接串",
          "value": "postgres://readonly@db.example.lan:5432/appdb",
          "type": 0
        }
      ],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z"
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000011",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000003",
      "type": 1,
      "name": "跳板机 SSH",
      "notes": "ssh ops@bastion.example.lan -p 2222\n密钥在 ~/.ssh/id_ed25519_demo",
      "favorite": false,
      "login": {
        "username": "ops",
        "password": "demo-ssh-pass",
        "totp": null,
        "uris": []
      },
      "fields": [],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z"
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000012",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000003",
      "type": 1,
      "name": "Docker Registry",
      "notes": "",
      "favorite": false,
      "login": {
        "username": "deploy",
        "password": "demo-reg-pass",
        "totp": null,
        "uris": [
          {
            "uri": "https://registry.example.com"
          }
        ]
      },
      "fields": [],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z"
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000013",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000005",
      "type": 1,
      "name": "OpenAI",
      "notes": "",
      "favorite": false,
      "login": {
        "username": "demo-account",
        "password": "sk-demo-000000000000000000000000",
        "totp": null,
        "uris": [
          {
            "uri": "https://platform.openai.com"
          }
        ]
      },
      "fields": [
        {
          "name": "组织 ID",
          "value": "org-demo0001",
          "type": 0
        }
      ],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z"
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000014",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000005",
      "type": 1,
      "name": "DeepSeek",
      "notes": "",
      "favorite": false,
      "login": {
        "username": "demo-account",
        "password": "sk-demo-111111111111111111111111",
        "totp": null,
        "uris": [
          {
            "uri": "https://platform.deepseek.com"
          }
        ]
      },
      "fields": [],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z"
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000015",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000005",
      "type": 1,
      "name": "GitHub Token",
      "notes": "只勾了 repo 和 workflow 两个 scope。",
      "favorite": false,
      "login": {
        "username": "demo-dev",
        "password": "ghp_demo0000000000000000000000000000",
        "totp": null,
        "uris": [
          {
            "uri": "https://github.com"
          }
        ]
      },
      "fields": [],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z"
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000016",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000005",
      "type": 2,
      "name": "企业微信机器人",
      "notes": "群机器人 Webhook，发构建通知用。",
      "favorite": false,
      "fields": [],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z",
      "secureNote": {
        "type": 0
      }
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000017",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000001",
      "type": 2,
      "name": "部署检查清单",
      "notes": "1. 备份数据库\n2. 打 tag 并跑 CI\n3. 灰度 10% 观察 30 分钟\n4. 全量发布\n5. 回归关键路径",
      "favorite": true,
      "secureNote": {
        "type": 0
      },
      "fields": []
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000018",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000002",
      "type": 2,
      "name": "路由器配置备注",
      "notes": "WAN 口 DHCP，LAN 192.168.1.0/24，DNS 指向 192.168.1.53。",
      "favorite": false,
      "secureNote": {
        "type": 0
      },
      "fields": []
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000019",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000002",
      "type": 3,
      "name": "示例信用卡",
      "notes": "",
      "favorite": false,
      "card": {
        "cardholderName": "DEMO USER",
        "brand": "Visa",
        "number": "4111111111111111",
        "expMonth": "08",
        "expYear": "2030",
        "code": "123"
      },
      "fields": []
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000020",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000002",
      "type": 4,
      "name": "示例身份信息",
      "notes": "",
      "favorite": false,
      "identity": {
        "title": "Mr",
        "firstName": "Demo",
        "lastName": "User",
        "address1": "示例路 1 号",
        "city": "示例市",
        "postalCode": "100000",
        "country": "CN",
        "phone": "13800000000",
        "email": "demo@example.com"
      },
      "fields": []
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000021",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000001",
      "type": 1,
      "name": "内部 Wiki",
      "notes": "",
      "favorite": false,
      "login": {
        "username": "demo.user",
        "password": "demo-pass-7",
        "totp": null,
        "uris": [
          {
            "uri": "https://wiki.example.com"
          }
        ]
      },
      "fields": [],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z"
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000022",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000001",
      "type": 1,
      "name": "监控面板",
      "notes": "",
      "favorite": false,
      "login": {
        "username": "viewer",
        "password": "demo-pass-8",
        "totp": null,
        "uris": [
          {
            "uri": "https://grafana.example.com"
          }
        ]
      },
      "fields": [],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z"
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000023",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000003",
      "type": 1,
      "name": "对象存储控制台",
      "notes": "",
      "favorite": false,
      "login": {
        "username": "deploy",
        "password": "demo-pass-9",
        "totp": null,
        "uris": [
          {
            "uri": "https://oss.example.com"
          }
        ]
      },
      "fields": [],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z"
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000024",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000002",
      "type": 1,
      "name": "域名注册商",
      "notes": "",
      "favorite": false,
      "login": {
        "username": "me@example.com",
        "password": "demo-pass-10",
        "totp": null,
        "uris": [
          {
            "uri": "https://domains.example.com"
          }
        ]
      },
      "fields": [],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z"
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000025",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000002",
      "type": 1,
      "name": "论坛账号",
      "notes": "",
      "favorite": false,
      "login": {
        "username": "demo_handle",
        "password": "demo-pass-11",
        "totp": null,
        "uris": [
          {
            "uri": "https://forum.example.com"
          }
        ]
      },
      "fields": [],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z"
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000026",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000002",
      "type": 1,
      "name": "Steam",
      "notes": "",
      "favorite": false,
      "login": {
        "username": "demo_handle",
        "password": "demo-pass-12",
        "totp": null,
        "uris": [
          {
            "uri": "https://store.example.com"
          }
        ]
      },
      "fields": [],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z"
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000027",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000003",
      "type": 1,
      "name": "云主机控制台",
      "notes": "",
      "favorite": false,
      "login": {
        "username": "ops",
        "password": "demo-pass-13",
        "totp": null,
        "uris": [
          {
            "uri": "https://cloud.example.com"
          }
        ]
      },
      "fields": [],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z"
    },
    {
      "id": "aaaaaaaa-0000-4000-8000-000000000028",
      "object": "item",
      "folderId": "f1b2c3d4-0000-4000-8000-000000000003",
      "type": 1,
      "name": "备份账号",
      "notes": "",
      "favorite": false,
      "login": {
        "username": "backup",
        "password": "demo-pass-14",
        "totp": null,
        "uris": []
      },
      "fields": [],
      "revisionDate": "2026-12-01T02:00:00.000Z",
      "creationDate": "2026-11-01T02:00:00.000Z"
    }
  ]
};
