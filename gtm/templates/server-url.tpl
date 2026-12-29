___TERMS_OF_SERVICE___

By creating or modifying this file you agree to the Google Tag Manager Community Template Gallery Developer Terms of Service available at https://developers.google.com/tag-manager/gallery-tos


___INFO___

{
  "type": "TAG",
  "id": "cvt_temp_public_id",
  "version": 1,
  "securityGroups": [],
  "displayName": "TrackStack - server URL",
  "description": "Gives every Google tag on the page the server container URL before any of them sends an event.",
  "containerContexts": [
    "WEB"
  ]
}


___TEMPLATE_PARAMETERS___

[
  {
    "type": "TEXT",
    "name": "serverUrl",
    "displayName": "Server container URL",
    "simpleValueType": true
  }
]


___SANDBOXED_JS_FOR_WEB_TEMPLATE___

const gtagSet = require('gtagSet');
gtagSet({ server_container_url: data.serverUrl });
data.gtmOnSuccess();


___WEB_PERMISSIONS___

[
  {
    "instance": {
      "key": {
        "publicId": "write_data_layer",
        "versionId": "1"
      },
      "param": [
        {
          "key": "keyPatterns",
          "value": {
            "type": 2,
            "listItem": [
              {
                "type": 1,
                "string": "server_container_url"
              }
            ]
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

Google turns the tag of a new GA4 property into a container of its own, which sends page_view before the configuration from this container arrives.


