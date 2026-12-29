___TERMS_OF_SERVICE___

By creating or modifying this file you agree to Google Tag Manager's Community
Template Gallery Developer Terms of Service available at
https://developers.google.com/tag-manager/gallery-tos (or such other URL as
Google may provide), as modified from time to time.


___INFO___

{
  "type": "MACRO",
  "id": "cvt_temp_public_id",
  "version": 1,
  "securityGroups": [],
  "displayName": "Event Data",
  "description": "Returns a value from the event data object by key path.",
  "containerContexts": [
    "SERVER"
  ]
}


___TEMPLATE_PARAMETERS___

[
  {
    "type": "TEXT",
    "name": "keyPath",
    "displayName": "Key Path",
    "simpleValueType": true,
    "help": "The key (or dot-separated path) in event data to read."
  },
  {
    "type": "TEXT",
    "name": "defaultValue",
    "displayName": "Default Value",
    "simpleValueType": true,
    "help": "Returned when the key path is not present.",
    "valueValidators": []
  }
]


___SANDBOXED_JS_FOR_SERVER___

const getEventData = require('getEventData');

const v = getEventData(data.keyPath);
if (v === undefined || v === null) {
  return data.defaultValue;
}
return v;


___SERVER_PERMISSIONS___

[
  {
    "instance": {
      "key": {
        "publicId": "read_event_data",
        "versionId": "1"
      },
      "param": [
        {
          "key": "eventDataAccess",
          "value": {
            "type": 1,
            "string": "any"
          }
        }
      ]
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

Created via API as part of TrackStack setup.
Used to extract event data fields for trigger filtering and tag parameters.


