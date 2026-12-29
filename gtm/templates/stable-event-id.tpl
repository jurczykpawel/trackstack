___TERMS_OF_SERVICE___

By creating or modifying this file you agree to the Google Tag Manager Community Template Gallery Developer Terms of Service available at https://developers.google.com/tag-manager/gallery-tos


___INFO___

{
  "type": "MACRO",
  "id": "cvt_temp_public_id",
  "version": 1,
  "securityGroups": [],
  "displayName": "${label} - stable event ID",
  "containerContexts": [
    "WEB"
  ]
}


___TEMPLATE_PARAMETERS___

[
  {
    "type": "TEXT",
    "name": "mode",
    "displayName": "mode",
    "simpleValueType": true
  },
  {
    "type": "TEXT",
    "name": "eventName",
    "displayName": "eventName",
    "simpleValueType": true
  },
  {
    "type": "TEXT",
    "name": "uniqueEventId",
    "displayName": "uniqueEventId",
    "simpleValueType": true
  },
  {
    "type": "TEXT",
    "name": "transactionId",
    "displayName": "transactionId",
    "simpleValueType": true
  },
  {
    "type": "TEXT",
    "name": "sharedId",
    "displayName": "sharedId",
    "simpleValueType": true
  }
]


___SANDBOXED_JS_FOR_WEB_TEMPLATE___

const storage = require('templateStorage');
const random = require('generateRandom');
const now = require('getTimestampMillis');
const events = 'view_item,view_item_list,select_item,add_to_cart,remove_from_cart,view_cart,begin_checkout,add_payment_info,add_shipping_info,purchase,generate_lead'.split(',');
if (events.indexOf(data.eventName) !== -1 && data.sharedId) return data.sharedId;
if (data.eventName === 'purchase' && data.transactionId) return '${source_brand}.purchase.' + data.transactionId;
const key = data.mode === 'page' || data.eventName === 'cookieconsent_change' ? 'page' : 'event.' + data.uniqueEventId;
let id = storage.getItem(key);
if (!id) {
  id = '${source_brand}.' + now() + '-' + random(100000000, 999999999);
  storage.setItem(key, id);
}
return id;


___WEB_PERMISSIONS___

[
  {
    "instance": {
      "key": {
        "publicId": "access_template_storage",
        "versionId": "1"
      },
      "param": []
    },
    "clientAnnotations": {
      "isEditedByUser": true
    },
    "isRequired": true
  }
]


___TESTS___

scenarios: []


___NOTES___

${label} first-party tracking variables (copy of WiR).


